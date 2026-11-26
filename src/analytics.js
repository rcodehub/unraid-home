'use strict';
/*
 * Visitor and security history. A flat file store in /config/analytics — no database server, no extra
 * container, nothing to install.
 *
 *   /config/analytics/2026-10-19.jsonl   one JSON object per line: every visit, sign-in and block for
 *                                        that day. Rotated daily, deleted after ANALYTICS_RAW_DAYS.
 *   /config/analytics/daily.json         one small rolled-up row per day (totals, countries, top
 *                                        addresses). Tiny, so it is kept for ANALYTICS_DAYS.
 *
 * The raw files answer "what happened at 04:12 last Tuesday"; the rollup answers "how many visits a day
 * over the last year" without reading a year of logs. Both are plain text you can read, grep or delete.
 *
 * Writes are buffered and appended, so a burst of traffic is a handful of disk writes, not one per hit.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const DAY_MS = 864e5;
const FLUSH_MS = 2000;        // how often buffered raw lines are appended
const ROLLUP_MS = 15000;      // how often the rolled-up day file is rewritten when it changed
const MAX_IPS_PER_DAY = 60;   // keep the busiest addresses per day, so a scan can't grow the file forever
const MAX_PATHS_PER_DAY = 40; // likewise for the paths scanners ask for: they will try thousands
const MAX_OPENS_PER_DAY = 60; // and for which apps were opened
const MAX_APPS_PER_DAY = 120; // and for the per-app uptime counters
const MAX_RAW_BYTES = 12 * 1024 * 1024; // per-day cap on the raw log
const TAIL_BYTES = 512 * 1024;          // how much of a raw file we read when listing recent events

// Kinds we record. "blocked_*" are the ones a blocklist / filter turned away.
const KINDS = new Set([
  'visit', 'login_ok', 'login_fail', 'lockout', 'logout', 'password_changed', 'twofa_changed',
  'blocked_geo', 'blocked_host', 'blocked_rate', 'blocked_origin', 'blocked_edit', 'container_action',
  'probe',        // a request for a path this app doesn't have: almost always a scanner looking for a way in
  'app_open',     // someone opened an app from a tile
  'uptime_down', 'uptime_up',  // a tile's Remote URL stopped or started answering
]);

const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n); // eslint-disable-line no-control-regex
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// A rough browser/OS name. We deliberately don't keep the full user-agent string: the family is enough
// to tell a phone from a bot, and the full string is a fingerprint.
function agentName(ua) {
  const s = String(ua || '');
  if (!s) return 'unknown';
  if (/bot|crawl|spider|slurp|curl|wget|python-requests|headless/i.test(s)) return 'bot';
  const os = /iPhone|iPad|iPod/i.test(s) ? 'iOS' : /Android/i.test(s) ? 'Android'
    : /Windows/i.test(s) ? 'Windows' : /Mac OS X|Macintosh/i.test(s) ? 'macOS'
      : /CrOS/i.test(s) ? 'ChromeOS' : /Linux/i.test(s) ? 'Linux' : '';
  const br = /Edg\//i.test(s) ? 'Edge' : /OPR\/|Opera/i.test(s) ? 'Opera'
    : /Firefox\//i.test(s) ? 'Firefox' : /Chrome\//i.test(s) ? 'Chrome'
      : /Safari\//i.test(s) ? 'Safari' : 'other';
  return os ? `${br} on ${os}` : br;
}

// full: keep the address as-is (what you want for spotting an attacker on your own server)
// masked: drop the last IPv4 octet / everything after the IPv6 /48, so the log can be shared
// none: don't record addresses at all
function maskIp(ip, mode) {
  const s = clean(ip, 64);
  if (!s || mode === 'none') return '';
  if (mode !== 'masked') return s;
  if (s.includes(':')) return `${s.split(':').slice(0, 3).join(':')}::`;
  const p = s.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0` : s;
}

const emptyDay = () => ({
  visits: 0, uniq: 0, lan: 0, remote: 0, loginOk: 0, loginFail: 0, lockout: 0, blocked: 0,
  probes: 0, opened: 0,
  kinds: {}, countries: {}, ips: {}, agents: {},
  paths: {},    // path -> times a scanner asked for it
  opens: {},    // app id -> times it was opened from a tile
  methods: {},  // password | authenticator | recovery -> successful sign-ins
  apps: {},     // app id -> { name, checks, down, outages } for availability
});

module.exports = function createAnalytics(opts = {}) {
  const {
    configDir, enabled = true, keepDays = 365, rawDays = 30, ipMode = 'full',
  } = opts;
  const dir = path.join(configDir, 'analytics');
  const rollupFile = path.join(dir, 'daily.json');

  let days = {};             // "YYYY-MM-DD" -> rolled-up row
  let today = dayOf(Date.now());
  let seenToday = new Set(); // distinct addresses today, for the unique count
  let buffer = [];           // raw lines waiting to be appended
  let dirty = false;
  let rawBytes = 0;
  let writing = Promise.resolve();
  let started = false;

  const queue = (fn) => { writing = writing.then(fn).catch((e) => console.error(`analytics: ${e.message}`)); return writing; };
  const rawFile = (d) => path.join(dir, `${d}.jsonl`);
  const bump = (obj, key, by = 1) => { if (key) obj[key] = (obj[key] || 0) + by; };

  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(rollupFile, 'utf8'));
      if (j && j.days && typeof j.days === 'object') days = j.days;
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`analytics: could not read ${rollupFile} (${e.message}); starting a new one`);
    }
    try { rawBytes = fs.statSync(rawFile(today)).size; } catch { rawBytes = 0; }
    // Rebuild today's row from today's raw log rather than trusting the stored one. The rollup is only
    // written every few seconds, so a container killed outright could otherwise lose the last few events
    // from the totals even though the raw log has them. Earlier days are already final.
    try {
      const lines = fs.readFileSync(rawFile(today), 'utf8').split('\n');
      const r = emptyDay();
      // Uptime check counters are rollup-only, so carry over what was stored rather than losing them.
      if (days[today] && days[today].apps) r.apps = days[today].apps;
      for (const line of lines) {
        if (!line) continue; // eslint-disable-line no-continue
        let e;
        try { e = JSON.parse(line); } catch { continue; } // eslint-disable-line no-continue
        if (!e || !KINDS.has(e.kind)) continue; // eslint-disable-line no-continue
        bump(r.kinds, e.kind);
        if (e.country) bump(r.countries, e.country);
        if (e.ip) bump(r.ips, e.ip);
        if (e.remote) r.remote++; else r.lan++;
        if (e.kind === 'visit') {
          r.visits++;
          if (e.agent) bump(r.agents, e.agent);
          if (e.ip) seenToday.add(e.ip);
        } else if (e.kind === 'login_ok') {
          r.loginOk++;
          if (e.method) bump(r.methods, e.method);
        } else if (e.kind === 'login_fail') r.loginFail++;
        else if (e.kind === 'lockout') r.lockout++;
        else if (e.kind === 'probe') { r.probes++; if (e.path) bump(r.paths, e.path); }
        else if (e.kind === 'app_open') { r.opened++; if (e.detail) bump(r.opens, e.detail); }
        else if (e.kind === 'uptime_down') { appRow(r, e.detail, '').outages++; }
        if (e.kind.startsWith('blocked_')) r.blocked++;
      }
      r.uniq = seenToday.size;
      trimIps(r);
      days[today] = r;
      dirty = true;
    } catch { /* no log for today */ }
  }

  function row(d) {
    if (!days[d]) days[d] = emptyDay();
    return days[d];
  }

  // Keep only the busiest entries in each map, so one scan of thousands of addresses or paths
  // can't bloat the file. Counts for what falls off are lost; the day's totals stay right.
  function trimMap(obj, limit, weight) {
    const keys = Object.keys(obj);
    if (keys.length <= limit) return obj;
    const by = weight || ((k) => obj[k]);
    const kept = {};
    for (const k of keys.sort((a, b) => by(b) - by(a)).slice(0, limit)) kept[k] = obj[k];
    return kept;
  }
  function trimIps(r) {
    r.ips = trimMap(r.ips, MAX_IPS_PER_DAY);
    r.paths = trimMap(r.paths, MAX_PATHS_PER_DAY);
    r.opens = trimMap(r.opens, MAX_OPENS_PER_DAY);
    r.apps = trimMap(r.apps, MAX_APPS_PER_DAY, (k) => (r.apps[k].checks || 0));
  }

  const appRow = (r, id, name) => {
    const key = clean(id, 80) || 'unknown';
    if (!r.apps[key]) r.apps[key] = { name: clean(name, 80) || key, checks: 0, down: 0, outages: 0 };
    else if (name && !r.apps[key].name) r.apps[key].name = clean(name, 80);
    return r.apps[key];
  };

  /*
   * One uptime check of one app. This only moves counters in the rolled-up day — it writes no line to the
   * raw log — because the checker runs every few minutes for every app and a line each time would be
   * thousands of lines a day for no extra insight. Outages themselves are logged, by record() above.
   */
  function check(id, name, up) {
    if (!enabled) return;
    rollDay(Date.now());
    const a = appRow(row(today), id, name);
    a.checks++;
    if (!up) a.down++;
    dirty = true;
  }

  function rollDay(now) {
    const d = dayOf(now);
    if (d === today) return;
    today = d;
    seenToday = new Set();
    rawBytes = 0;
    prune();
  }

  function record(ev) {
    if (!enabled) return null;
    const kind = clean(ev.kind, 32);
    if (!KINDS.has(kind)) return null;
    const now = Date.now();
    rollDay(now);

    const ip = maskIp(ev.ip, ipMode);
    const e = {
      t: new Date(now).toISOString(),
      kind,
      ip,
      country: clean(ev.country, 4) || 'XX',
      remote: !!ev.remote,
      agent: ev.agent ? agentName(ev.agent) : '',
      path: clean(ev.path, 120),
      detail: clean(ev.detail, 200),
      ...(ev.method ? { method: clean(ev.method, 20) } : {}),
    };

    const r = row(today);
    bump(r.kinds, kind);
    if (ev.country) bump(r.countries, e.country);
    if (ip) bump(r.ips, ip);
    if (e.remote) r.remote++; else r.lan++;
    if (kind === 'visit') {
      r.visits++;
      if (e.agent) bump(r.agents, e.agent);
      if (ip && !seenToday.has(ip)) { seenToday.add(ip); }
      r.uniq = seenToday.size || r.uniq;
    } else if (kind === 'login_ok') {
      r.loginOk++;
      if (ev.method) bump(r.methods, clean(ev.method, 20));
    } else if (kind === 'login_fail') r.loginFail++;
    else if (kind === 'lockout') r.lockout++;
    else if (kind === 'probe') { r.probes++; if (e.path) bump(r.paths, e.path); }
    else if (kind === 'app_open') { r.opened++; if (e.detail) bump(r.opens, e.detail); }
    else if (kind === 'uptime_down') { const a = appRow(r, e.detail, ev.appName); a.outages++; }
    if (kind.startsWith('blocked_')) r.blocked++;
    trimIps(r);

    dirty = true;
    if (rawBytes < MAX_RAW_BYTES) buffer.push(JSON.stringify(e));
    return e;
  }

  async function flush() {
    if (!buffer.length) return;
    const lines = buffer;
    buffer = [];
    const text = `${lines.join('\n')}\n`;
    rawBytes += Buffer.byteLength(text);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.appendFile(rawFile(today), text, { mode: 0o600 });
  }

  async function saveRollup() {
    if (!dirty) return;
    dirty = false;
    await fsp.mkdir(dir, { recursive: true });
    const tmp = `${rollupFile}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify({ version: 1, days }, null, 0)}\n`, { mode: 0o600 });
    await fsp.rename(tmp, rollupFile);
  }

  function prune() {
    const cutRaw = dayOf(Date.now() - rawDays * DAY_MS);
    const cutDay = dayOf(Date.now() - keepDays * DAY_MS);
    for (const d of Object.keys(days)) if (d < cutDay) delete days[d];
    dirty = true;
    queue(async () => {
      let names = [];
      try { names = await fsp.readdir(dir); } catch { return; }
      for (const n of names) {
        const m = n.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/);
        if (m && m[1] < cutRaw) await fsp.unlink(path.join(dir, n)).catch(() => {});
      }
    });
  }

  // Last `n` events, newest first, reading raw day files backwards. `kinds` optionally filters.
  async function recent(n = 100, kinds = null) {
    if (!enabled) return [];
    await queue(flush);
    const want = kinds && kinds.length ? new Set(kinds) : null;
    const out = [];
    for (let i = 0; i < rawDays + 1 && out.length < n; i++) {
      const d = dayOf(Date.now() - i * DAY_MS);
      let text = '';
      try {
        const fh = await fsp.open(rawFile(d), 'r');
        try {
          const { size } = await fh.stat();
          const start = Math.max(0, size - TAIL_BYTES);
          const buf = Buffer.alloc(size - start);
          await fh.read(buf, 0, buf.length, start);
          text = buf.toString('utf8');
          if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop a half line
        } finally { await fh.close(); }
      } catch { continue; } // eslint-disable-line no-continue
      const lines = text.split('\n').filter(Boolean);
      for (let j = lines.length - 1; j >= 0 && out.length < n; j--) {
        try {
          const e = JSON.parse(lines[j]);
          if (!want || want.has(e.kind)) out.push(e);
        } catch { /* damaged line */ }
      }
    }
    return out;
  }

  /*
   * The event log, newest first, a page at a time, for the Recent activity list.
   *   filter    'blocked' (wrong passwords, lockouts, blocked requests, scans), 'allowed' (page loads,
   *             sign-ins, sign-outs, apps opened) or 'all'
   *   internet  only events from outside your home network
   *   cursor    where the previous page stopped ('YYYY-MM-DD:<line>'); blank starts from the newest
   * Returns { events, next } — `next` is the cursor for the following page, or null at the end. Day files
   * are only ever appended to, so a cursor stays valid while new events arrive.
   */
  const FILTERS = {
    blocked: (k) => k === 'login_fail' || k === 'lockout' || k === 'probe' || k.startsWith('blocked_'),
    allowed: (k) => k === 'visit' || k === 'login_ok' || k === 'logout' || k === 'app_open',
    all: (k) => k !== 'uptime_down' && k !== 'uptime_up',
  };
  async function events({ filter = 'blocked', internet = false, cursor = '', limit = 50 } = {}) {
    if (!enabled) return { events: [], next: null };
    await queue(flush);
    const want = FILTERS[filter] || FILTERS.blocked;
    const n = Math.max(1, Math.min(200, Math.floor(limit) || 50));
    const m = /^(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(cursor || '');
    const oldest = dayOf(Date.now() - rawDays * DAY_MS);
    let day = m ? m[1] : dayOf(Date.now());
    let stop = m ? Number(m[2]) : Infinity; // read lines below this index
    const out = [];
    while (day >= oldest) {
      let lines = [];
      try { lines = (await fsp.readFile(rawFile(day), 'utf8')).split('\n'); } catch { /* no file that day */ }
      for (let i = Math.min(stop, lines.length) - 1; i >= 0; i--) {
        if (!lines[i]) continue; // eslint-disable-line no-continue
        let e;
        try { e = JSON.parse(lines[i]); } catch { continue; } // eslint-disable-line no-continue
        if (!want(String(e.kind || '')) || (internet && !e.remote)) continue; // eslint-disable-line no-continue
        out.push(e);
        if (out.length >= n) return { events: out, next: `${day}:${i}` };
      }
      day = dayOf(new Date(`${day}T12:00:00Z`).getTime() - DAY_MS);
      stop = Infinity;
    }
    return { events: out, next: null };
  }

  /*
   * The security picture of the last `span` days (up to ANALYTICS_RAW_DAYS), from the raw log: totals,
   * the addresses doing the most damage, and every address that signed in from the internet (so you can
   * check you recognise them). Cached for half a minute: it reads a few days of log.
   */
  let secCache = { key: '', at: 0, value: null };
  async function security(span = 7) {
    if (!enabled) return null;
    const days = Math.max(1, Math.min(rawDays, Math.floor(span) || 7));
    if (secCache.key === String(days) && Date.now() - secCache.at < 30e3) return secCache.value;
    await queue(flush);
    const totals = { loginFail: 0, lockout: 0, blocked: 0, probes: 0, loginOkRemote: 0, visitsRemote: 0, badAddresses: 0 };
    const bad = new Map();     // ip -> { ip, country, fails, lockouts, blocked, probes, last }
    const signins = new Map(); // ip -> { ip, country, count, last, methods }
    const badCountries = {};
    for (let i = days - 1; i >= 0; i--) {
      let text = '';
      try { text = await fsp.readFile(rawFile(dayOf(Date.now() - i * DAY_MS)), 'utf8'); } catch { continue; } // eslint-disable-line no-continue
      for (const line of text.split('\n')) {
        if (!line) continue; // eslint-disable-line no-continue
        let e;
        try { e = JSON.parse(line); } catch { continue; } // eslint-disable-line no-continue
        const k = String(e.kind || '');
        if (k === 'visit' && e.remote) totals.visitsRemote++;
        if (k === 'login_ok' && e.remote) {
          totals.loginOkRemote++;
          const key = e.ip || '(not recorded)';
          const r = signins.get(key) || { ip: e.ip || '', country: e.country || '', count: 0, last: '', methods: {} };
          r.count++; r.last = e.t; if (e.country && e.country !== 'XX') r.country = e.country;
          if (e.method) r.methods[e.method] = (r.methods[e.method] || 0) + 1;
          signins.set(key, r);
        }
        if (!FILTERS.blocked(k)) continue; // eslint-disable-line no-continue
        if (k === 'login_fail') totals.loginFail++;
        else if (k === 'lockout') totals.lockout++;
        else if (k === 'probe') totals.probes++;
        else totals.blocked++;
        if (e.country && e.country !== 'XX') bump(badCountries, e.country);
        const key = e.ip || '(not recorded)';
        const r = bad.get(key) || { ip: e.ip || '', country: '', fails: 0, lockouts: 0, blocked: 0, probes: 0, total: 0, last: '' };
        if (k === 'login_fail') r.fails++; else if (k === 'lockout') r.lockouts++; else if (k === 'probe') r.probes++; else r.blocked++;
        r.total++; r.last = e.t;
        if (e.country && e.country !== 'XX') r.country = e.country;
        bad.set(key, r);
      }
    }
    totals.badAddresses = [...bad.keys()].filter((k) => k !== '(not recorded)').length;
    const value = {
      days, totals,
      offenders: [...bad.values()].sort((a, b) => (b.fails * 5 + b.lockouts * 20 + b.total) - (a.fails * 5 + a.lockouts * 20 + a.total)).slice(0, 15),
      signins: [...signins.values()].sort((a, b) => (b.last > a.last ? 1 : -1)).slice(0, 15),
      countries: Object.entries(badCountries).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count })),
      ipMode,
    };
    secCache = { key: String(days), at: Date.now(), value };
    return value;
  }

  /*
   * Everything recorded about one address, for the address popup: the whole raw log of the last
   * ANALYTICS_RAW_DAYS days (only lines that mention it are parsed), plus how many events the daily
   * rollup counted for it on older days.
   */
  async function history(ip) {
    if (!enabled || !ip) return null;
    await queue(flush);
    const needle = `"ip":${JSON.stringify(ip)}`;
    const out = { total: 0, first: '', last: '', kinds: {}, countries: {}, agents: {}, paths: {}, remote: 0, lan: 0, recent: [], olderDays: 0, olderEvents: 0 };
    const recent = [];
    for (let i = rawDays; i >= 0; i--) {
      const d = dayOf(Date.now() - i * DAY_MS);
      let text = '';
      try { text = await fsp.readFile(rawFile(d), 'utf8'); } catch { continue; } // eslint-disable-line no-continue
      for (const line of text.split('\n')) {
        if (!line.includes(needle)) continue; // eslint-disable-line no-continue
        let e;
        try { e = JSON.parse(line); } catch { continue; } // eslint-disable-line no-continue
        if (e.ip !== ip) continue; // eslint-disable-line no-continue
        out.total++;
        if (!out.first) out.first = e.t;
        out.last = e.t;
        bump(out.kinds, e.kind);
        if (e.country && e.country !== 'XX') bump(out.countries, e.country);
        if (e.agent) bump(out.agents, e.agent);
        if (e.kind === 'probe' && e.path) bump(out.paths, e.path);
        if (e.remote) out.remote++; else out.lan++;
        recent.push({ t: e.t, kind: e.kind, path: e.path || '', detail: e.detail || '', country: e.country || '' });
        if (recent.length > 200) recent.shift();
      }
    }
    out.recent = recent.slice(-30).reverse();
    // Older days only survive as per-day address counts in the rollup.
    const cut = dayOf(Date.now() - rawDays * DAY_MS);
    for (const [day, r] of Object.entries(days)) {
      if (day >= cut || !r.ips || !r.ips[ip]) continue; // eslint-disable-line no-continue
      out.olderDays++;
      out.olderEvents += r.ips[ip];
    }
    const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
    out.kinds = top(out.kinds, 20);
    out.countries = top(out.countries, 10);
    out.agents = top(out.agents, 8);
    out.paths = top(out.paths, 15);
    out.ipMode = ipMode;
    return out;
  }

  // Everything the dashboard needs for the last `days` days, in one object.
  function summary(span = 30) {
    const n = Math.max(1, Math.min(keepDays, Math.floor(span) || 30));
    rollDay(Date.now());
    const series = [];
    const totals = { visits: 0, uniq: 0, lan: 0, remote: 0, loginOk: 0, loginFail: 0, lockout: 0, blocked: 0, probes: 0, opened: 0 };
    const countries = {}; const ips = {}; const agents = {}; const kinds = {};
    const paths = {}; const opens = {}; const methods = {}; const apps = {};
    for (let i = n - 1; i >= 0; i--) {
      const d = dayOf(Date.now() - i * DAY_MS);
      const r = days[d] || emptyDay();
      series.push({
        day: d, visits: r.visits, uniq: r.uniq, loginOk: r.loginOk, loginFail: r.loginFail,
        lockout: r.lockout, blocked: r.blocked, lan: r.lan, remote: r.remote,
        probes: r.probes || 0, opened: r.opened || 0,
      });
      for (const k of Object.keys(totals)) totals[k] += r[k] || 0;
      for (const [k, v] of Object.entries(r.countries || {})) bump(countries, k, v);
      for (const [k, v] of Object.entries(r.ips || {})) bump(ips, k, v);
      for (const [k, v] of Object.entries(r.agents || {})) bump(agents, k, v);
      for (const [k, v] of Object.entries(r.kinds || {})) bump(kinds, k, v);
      for (const [k, v] of Object.entries(r.paths || {})) bump(paths, k, v);
      for (const [k, v] of Object.entries(r.opens || {})) bump(opens, k, v);
      for (const [k, v] of Object.entries(r.methods || {})) bump(methods, k, v);
      for (const [k, v] of Object.entries(r.apps || {})) {
        if (!apps[k]) apps[k] = { id: k, name: v.name || k, checks: 0, down: 0, outages: 0 };
        apps[k].name = v.name || apps[k].name;
        apps[k].checks += v.checks || 0;
        apps[k].down += v.down || 0;
        apps[k].outages += v.outages || 0;
      }
    }
    // "uniq" summed across days counts a daily visitor once per day; say so rather than pretend otherwise.
    const top = (o, lim) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, lim).map(([name, count]) => ({ name, count }));
    return {
      enabled, days: n, ipMode, keepDays, rawDays,
      from: series[0] ? series[0].day : today, to: today,
      totals, series,
      countries: top(countries, 12), ips: top(ips, 15), agents: top(agents, 8), kinds,
      paths: top(paths, 15), opens: top(opens, 15), methods,
      // Availability is counted in checks, so it is accurate to the check interval (UPTIME_MINUTES).
      apps: Object.values(apps)
        .filter((a) => a.checks > 0)
        // Floored, not rounded: 99.95% should read 99.9%, never 100%, when there were misses.
        .map((a) => ({ ...a, up: Math.floor(((a.checks - a.down) / a.checks) * 1000) / 10 }))
        .sort((a, b) => a.up - b.up || b.checks - a.checks)
        .slice(0, 40),
      recordedDays: Object.keys(days).length,
    };
  }

  function start() {
    if (!enabled || started) return;
    started = true;
    load();
    prune();
    const t1 = setInterval(() => queue(flush), FLUSH_MS); t1.unref();
    const t2 = setInterval(() => queue(saveRollup), ROLLUP_MS); t2.unref();
    const t3 = setInterval(prune, 6 * 3600e3); t3.unref();
  }

  // Called on shutdown so the last few events aren't lost.
  const stop = () => queue(async () => { await flush(); dirty = true; await saveRollup(); });

  return { start, stop, record, check, recent, history, events, security, summary, enabled, agentName, flush: () => queue(async () => { await flush(); await saveRollup(); }) };
};
module.exports.agentName = agentName;
module.exports.maskIp = maskIp;
