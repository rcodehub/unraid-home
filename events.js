'use strict';
/*
 * Activity log: sign-ins, lockouts, blocked visitors, password / 2FA changes, uptime changes and so on.
 * Kept in memory (last N) and appended to /config/events.jsonl so it survives restarts.
 * Other parts subscribe with on(fn): the notifier uses that to send alerts.
 */
const fs = require('fs');
const path = require('path');

const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n); // eslint-disable-line no-control-regex

module.exports = function createEvents({ configDir, max = 500 }) {
  const file = path.join(configDir, 'events.jsonl');
  let list = [];
  const subs = [];
  let lines = 0;
  let writing = Promise.resolve();

  try {
    const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    lines = rows.length;
    for (const r of rows.slice(-max)) { try { const e = JSON.parse(r); if (e && e.type && e.t) list.push(e); } catch { /* skip a damaged line */ } }
  } catch { /* no log yet */ }

  const persist = (fn) => { writing = writing.then(fn).catch((e) => console.error(`events: ${e.message}`)); };

  function add(ev) {
    const e = {
      t: new Date().toISOString(), type: str(ev.type, 40), ip: str(ev.ip, 64), country: str(ev.country, 4),
      remote: !!ev.remote, detail: str(ev.detail, 240),
    };
    list.push(e);
    if (list.length > max) list = list.slice(-max);
    persist(async () => {
      await fs.promises.mkdir(configDir, { recursive: true });
      if (++lines > max * 2) { // compact now and then so the file stays small
        lines = list.length;
        await fs.promises.writeFile(file, list.map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 });
      } else {
        await fs.promises.appendFile(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
      }
    });
    for (const fn of subs) { try { fn(e); } catch (err) { console.error(`events: subscriber failed: ${err.message}`); } }
    return e;
  }

  return {
    add,
    on: (fn) => subs.push(fn),
    recent: (n = 100) => list.slice(-Math.max(1, Math.min(max, n))).reverse(),
    all: () => list,
  };
};
