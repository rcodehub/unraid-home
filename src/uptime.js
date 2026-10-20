'use strict';
/*
 * Checks each tile's remote address from the server every few minutes, so you see whether the whole path
 * (DNS -> Cloudflare -> tunnel -> Nginx Proxy Manager -> app) works, not just whether the container runs.
 *   up    the address answered (any 1xx-3xx, or 401/403 from a login wall)
 *   warn  it answered 404: usually a missing proxy host in Nginx Proxy Manager
 *   down  5xx (Cloudflare 502/52x/530 or the app's own error) or no answer; needs 2 misses in a row
 * Redirects are not followed, so a Cloudflare Access login counts as "up".
 */
const http = require('http');
const https = require('https');

function probe(url, timeout = 8000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { resolve({ s: 'down', error: 'bad address' }); return; }
    if (!/^https?:$/.test(u.protocol)) { resolve({ s: 'down', error: 'bad address' }); return; }
    if (/^169\.254\./.test(u.hostname)) { resolve({ s: 'down', error: 'address not allowed' }); return; }
    const t0 = Date.now();
    const req = (u.protocol === 'https:' ? https : http).request({
      hostname: u.hostname, port: u.port || undefined, path: `${u.pathname || '/'}${u.search}`, method: 'GET', timeout,
      headers: { 'User-Agent': 'server-home-uptime/1', Accept: '*/*' },
    }, (res) => {
      const code = res.statusCode;
      res.destroy();
      const ms = Date.now() - t0;
      if (code === 404) resolve({ s: 'warn', code, ms });
      else if (code >= 500) resolve({ s: 'down', code, ms });
      else resolve({ s: 'up', code, ms });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => resolve({ s: 'down', error: e.code || e.message }));
    req.end();
  });
}

module.exports = function createUptime({ targets, events, minutes, onCheck }) {
  const state = new Map(); // id -> { s, code, ms, at, miss, error, url }
  let running = false;
  let timer = null;

  async function checkAll() {
    if (running) return;
    running = true;
    try {
      const list = targets();
      const ids = new Set(list.map((t) => t.id));
      for (const k of [...state.keys()]) if (!ids.has(k)) state.delete(k);
      const queue = list.slice();
      const worker = async () => {
        for (let t = queue.shift(); t; t = queue.shift()) {
          const r = await probe(t.url);
          const prev = state.get(t.id);
          const cur = { s: r.s, code: r.code || null, ms: r.ms || null, error: r.error || '', at: Date.now(), miss: 0, url: t.url, shown: prev ? prev.shown : null };
          if (r.s === 'down') {
            cur.miss = (prev ? prev.miss : 0) + 1;
            if (cur.miss < 2 && prev && prev.shown && prev.shown !== 'down') { cur.s = prev.s; cur.hold = true; } // one miss: wait for a second
          }
          const eff = cur.s;
          // Every check feeds the availability counters (a counter move, not a log line); only a change
          // of state is worth an event.
          if (onCheck) { try { onCheck(t, eff !== 'down', prev && prev.shown ? prev.shown : null); } catch { /* never let history break a check */ } }
          if (events && prev && prev.shown && prev.shown !== eff) {
            const why = r.code ? `HTTP ${r.code}` : (r.error || 'no answer');
            if (eff === 'down') events.add({ type: 'uptime_down', detail: `${t.name}: ${t.url} (${why})` });
            else if (prev.shown === 'down') events.add({ type: 'uptime_up', detail: `${t.name}: ${t.url} is answering again` });
          }
          cur.shown = eff;
          state.set(t.id, cur);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } finally { running = false; }
  }

  function start() {
    setTimeout(checkAll, 30e3).unref();
    timer = setInterval(checkAll, Math.max(1, minutes) * 60e3);
    timer.unref();
  }

  return {
    start, checkAll,
    get: (id) => { const x = state.get(id); return x ? { s: x.s, code: x.code, ms: x.ms, at: x.at, error: x.error } : null; },
    all: () => [...state.entries()].map(([id, x]) => ({ id, url: x.url, s: x.s, code: x.code, ms: x.ms, error: x.error, at: x.at })),
  };
};
module.exports.probe = probe;
