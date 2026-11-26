'use strict';
/* Runs the sync on a timer, when the browser starts, when settings change, and when the popup asks. */
/* global importScripts, api, syncNow, schedule */
if (typeof importScripts === 'function') importScripts('sync.js'); // Chrome; Firefox lists sync.js itself

api.runtime.onInstalled.addListener(() => { schedule(); });
api.runtime.onStartup.addListener(() => { schedule(); });
api.alarms.onAlarm.addListener((a) => { if (a.name === 'sync') syncNow(); });
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (['url', 'folder', 'place', 'which', 'groups', 'hidden', 'minutes'].some((k) => k in changes)) schedule();
});
api.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === 'sync') {
    syncNow().then(reply, (e) => reply({ ok: false, kind: 'error', message: String(e && e.message ? e.message : e) }));
    return true; // answers later
  }
  return false;
});
