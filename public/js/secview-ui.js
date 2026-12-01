'use strict';
/*
 * The Visitors page's security parts:
 *   - Security overview: a checklist of how the page is protected, who is locked out right now (with Unlock),
 *     the last few days' attackers and every sign-in from the internet.
 *   - Recent activity: the event log, blocked / allowed / everything, a page at a time with Load more.
 * Home network only, like the rest of the Visitors page. Uses el / api / toast / render from app.js and
 * ipLink from ipinfo-ui.js.
 */

const secoState = { data: null, loading: false, error: '', network: false, days: 7, loadedFor: 0, busy: '' };
const actState = { filter: 'blocked', internet: true, events: [], next: null, loading: false, error: '', network: false, more: false, key: '' };

/*
 * A request that got no answer at all (the server restarting, a dropped connection) is tried again on its
 * own: as soon as the page's regular refresh gets through again (app.js calls this), or when you press
 * Try again. Other errors (403 away from home, say) stay until you act.
 */
function secviewRecover() {
  if (secoState.network && !secoState.loading) secoLoad(true);
  if (actState.network && !actState.loading) actLoad(actState.more);
}
// The error line with a Try again button.
function secviewError(msg, retry) {
  const p = el('p', 'npm-error', `${msg} `);
  const b = el('button', 'btn small', 'Try again'); b.type = 'button';
  b.addEventListener('click', retry);
  p.append(b);
  return p;
}

// Every kind of event, as a short label, and whether it counts as trouble.
const ACT_LABELS = {
  visit: 'page load', login_ok: 'signed in', logout: 'signed out', app_open: 'opened app',
  login_fail: 'wrong password', lockout: 'locked out', probe: 'scan',
  blocked_geo: 'blocked: country', blocked_host: 'blocked: host name', blocked_rate: 'blocked: too many requests',
  blocked_origin: 'blocked: cross-site', blocked_edit: 'blocked: edit from outside',
  password_changed: 'password changed', twofa_changed: 'two-factor changed', container_action: 'container action',
};
const actBad = (k) => k === 'login_fail' || k === 'lockout' || k === 'probe' || String(k).startsWith('blocked_');
const actGood = (k) => k === 'login_ok' || k === 'app_open' || k === 'visit';
const secoWhen = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(); };
const looksLikeIp = (s) => /^[0-9.]+$/.test(s) || /^[0-9a-f:]+$/i.test(s);

/* ---------------------------------------------------------------- Security overview */

async function secoLoad(force) {
  if (secoState.loading) return;
  if (!force && secoState.data && secoState.loadedFor === secoState.days) return;
  secoState.loading = true;
  try {
    secoState.data = await api('GET', `api/security/overview?days=${secoState.days}`);
    secoState.loadedFor = secoState.days;
    secoState.error = ''; secoState.network = false;
  } catch (e) { secoState.error = e.message; secoState.network = !!e.network; }
  secoState.loading = false;
  render();
}

async function secoUnlock(key) {
  secoState.busy = key; render();
  try {
    const r = await api('POST', 'api/security/unlock', { key });
    if (secoState.data) secoState.data.lockouts = r.lockouts;
    toast(`${key} can try to sign in again`);
  } catch (e) { toast(e.message); }
  secoState.busy = ''; render();
}

const SECO_ICON = { good: '✓', warn: '!', bad: '✕', info: 'i' };

function secoChecklist(checks) {
  const wrap = el('div', 'seco-checks');
  const count = (st) => checks.filter((c) => c.state === st).length;
  const sum = el('div', 'seco-sum');
  const parts = [['good', 'in place'], ['warn', 'worth a look'], ['bad', 'to fix']].filter(([st]) => count(st));
  for (const [st, word] of parts) sum.append(el('span', `seco-pill ${st}`, `${count(st)} ${word}`));
  wrap.append(sum);
  // Problems first, then things to look at and suggestions; what is already in place folds away.
  const order = { bad: 0, warn: 1, info: 2, good: 3 };
  const fine = el('details', 'seco-fine');
  fine.append(el('summary', null, `${count('good')} thing${count('good') === 1 ? '' : 's'} already in place`));
  for (const c of [...checks].sort((a, b) => order[a.state] - order[b.state])) {
    const row = el('div', `seco-row ${c.state}`);
    const icon = el('span', `seco-icon ${c.state}`, SECO_ICON[c.state] || '');
    icon.setAttribute('aria-label', c.state === 'good' ? 'OK' : c.state === 'bad' ? 'Problem' : c.state === 'warn' ? 'Worth a look' : 'Note');
    const text = el('div', 'seco-text');
    text.append(el('strong', null, c.title), el('span', null, c.detail));
    if (c.where) text.append(el('span', 'seco-where', c.where));
    row.append(icon, text);
    (c.state === 'good' ? fine : wrap).append(row);
  }
  if (count('good')) wrap.append(fine);
  return wrap;
}

function secoTable(head, rows) {
  const wrap = el('div', 'seco-table-wrap');
  const t = el('table', 'viz-data seco-table');
  const tr = el('tr');
  for (const h of head) tr.append(el('th', null, h));
  t.append(tr);
  for (const r of rows) {
    const row = el('tr');
    for (const c of r) { const td = el('td'); if (c instanceof Node) td.append(c); else td.textContent = c == null ? '' : String(c); row.append(td); }
    t.append(row);
  }
  wrap.append(t);
  return wrap;
}

function securityOverviewBox(d) {
  if (d.remote) return document.createDocumentFragment();
  const box = el('section', 'remote-box seco-box');
  box.append(el('h3', 'npm-title', 'Security'));
  box.append(el('p', 'hint', 'How this page is protected, who is locked out right now, and who has been trying to get in. Click an address for who it belongs to.'));

  if (secoState.error) { box.append(secviewError(secoState.error, () => secoLoad(true))); return box; }
  if (!secoState.data || secoState.loadedFor !== secoState.days) { secoLoad(); box.append(el('p', 'hint', 'Loading…')); return box; }
  const s = secoState.data;

  box.append(secoChecklist(s.checks));

  // Locked out right now
  box.append(el('h5', null, 'Locked out right now'));
  if (!s.lockouts.length) box.append(el('p', 'hint', 'Nobody is locked out of the login.'));
  else {
    const list = el('div', 'viz-recent');
    for (const l of s.lockouts) {
      const row = el('div', 'sec-line');
      row.append(el('span', 'sec-chip bad', 'locked out'));
      row.append(looksLikeIp(l.key) ? ipLink(l.key) : l.key, ` until ${new Date(l.until).toLocaleString()}${l.strikes > 1 ? ` (lockout #${l.strikes})` : ''}`);
      const b = el('button', 'btn small', secoState.busy === l.key ? 'Unlocking…' : 'Unlock'); b.type = 'button';
      b.disabled = !!secoState.busy;
      b.title = 'Let this address try to sign in again now. Only do this if it is you or someone you know.';
      b.addEventListener('click', () => secoUnlock(l.key));
      row.append(b);
      list.append(row);
    }
    box.append(list);
  }

  if (!s.analytics || !s.stats) {
    box.append(el('p', 'hint', 'Turn on the visitor history (Settings → Visitor history) to see attacks and sign-ins here.'));
    return box;
  }
  const st = s.stats;

  const bar = el('div', 'viz-controls');
  for (const [n, label] of [[1, 'Today'], [7, '7 days'], [30, '30 days']]) {
    const b = el('button', `btn viz-range${secoState.days === n ? ' on' : ''}`, label); b.type = 'button';
    b.addEventListener('click', () => { secoState.days = n; secoLoad(true); });
    bar.append(b);
  }
  const again = el('button', 'btn', 'Refresh'); again.type = 'button';
  again.addEventListener('click', () => secoLoad(true));
  bar.append(again);
  box.append(bar);

  const t = st.totals;
  const tiles = el('div', 'viz-tiles');
  tiles.append(
    vizTile('Wrong passwords', t.loginFail, `${t.lockout} lockout${t.lockout === 1 ? '' : 's'}`),
    vizTile('Blocked requests', t.blocked, 'country, host, rate, cross-site'),
    vizTile('Scans', t.probes, 'bots looking for a way in'),
    vizTile('Attacking addresses', t.badAddresses, st.countries.length ? `mostly ${st.countries.slice(0, 3).map((c) => c.name).join(', ')}` : 'distinct addresses'),
    vizTile('Sign-ins from outside', t.loginOkRemote, `${t.visitsRemote} page load${t.visitsRemote === 1 ? '' : 's'} from outside`),
  );
  box.append(tiles);

  box.append(el('h5', null, 'Sign-ins from the internet'));
  if (!st.signins.length) box.append(el('p', 'hint', `No sign-ins from outside your home network ${st.days === 1 ? 'today' : `in the last ${st.days} days`}.`));
  else {
    box.append(el('p', 'hint', 'Check you recognise every one of these. If one isn\'t you, change the password (it signs every other device out) and set up the authenticator app.'));
    box.append(secoTable(['Address', 'Country', 'Sign-ins', 'How', 'Last'], st.signins.map((r) => [
      r.ip ? ipLink(r.ip) : 'not recorded', r.country || '', r.count,
      Object.entries(r.methods || {}).map(([k, n]) => `${k}${n > 1 ? ` ×${n}` : ''}`).join(', ') || '—', secoWhen(r.last),
    ])));
  }

  box.append(el('h5', null, 'Most active attackers'));
  if (!st.offenders.length) box.append(el('p', 'hint', 'Nobody has tried anything. Quiet is good.'));
  else {
    box.append(secoTable(['Address', 'Country', 'Wrong passwords', 'Lockouts', 'Blocked', 'Scans', 'Last seen'], st.offenders.map((r) => [
      r.ip ? ipLink(r.ip) : 'not recorded', r.country || '', r.fails, r.lockouts, r.blocked, r.probes, secoWhen(r.last),
    ])));
  }
  return box;
}

/* ---------------------------------------------------------------- Recent activity (paged) */

const actKey = () => `${actState.filter}|${actState.internet ? 1 : 0}`;

async function actLoad(more) {
  if (actState.loading) return;
  const key = actKey();
  if (!more) { actState.events = []; actState.next = null; }
  actState.loading = true; actState.key = key; actState.error = ''; actState.network = false; actState.more = !!more;
  if (more) render();
  try {
    const q = new URLSearchParams({ filter: actState.filter, limit: '50' });
    if (actState.internet) q.set('internet', '1');
    if (more && actState.next) q.set('cursor', actState.next);
    const r = await api('GET', `api/analytics/events?${q}`);
    if (actKey() === key) { actState.events = more ? [...actState.events, ...r.events] : r.events; actState.next = r.next; }
  } catch (e) { actState.error = e.message; actState.network = !!e.network; }
  actState.loading = false;
  render();
}

function activityBox() {
  const box = el('div', 'act-box');
  box.append(el('h5', null, 'Recent activity'));
  const bar = el('div', 'viz-controls');
  const seg = el('div', 'tp-seg act-seg');
  for (const [v, label, title] of [
    ['blocked', 'Blocked & failed', 'Wrong passwords, lockouts, blocked requests and scans'],
    ['allowed', 'Allowed', 'Page loads, sign-ins, sign-outs and apps opened'],
    ['all', 'Everything', 'Every recorded event'],
  ]) {
    const b = el('button', null, label); b.type = 'button'; b.title = title;
    b.setAttribute('aria-pressed', String(actState.filter === v));
    b.addEventListener('click', () => { if (actState.filter !== v) { actState.filter = v; actLoad(false); } });
    seg.append(b);
  }
  const lab = el('label', 'check act-only');
  const cb = el('input'); cb.type = 'checkbox'; cb.checked = actState.internet;
  cb.addEventListener('change', () => { actState.internet = cb.checked; actLoad(false); });
  lab.append(cb, ' Only from the internet');
  bar.append(seg, lab);
  box.append(bar);

  if (actState.key !== actKey() && !actState.loading) { actLoad(false); box.append(el('p', 'hint', 'Loading…')); return box; }
  if (actState.error) box.append(secviewError(actState.error, () => actLoad(actState.more)));
  if (!actState.events.length && actState.loading) { box.append(el('p', 'hint', 'Loading…')); return box; }
  if (!actState.events.length) {
    box.append(el('p', 'hint', actState.filter === 'blocked' ? 'Nothing blocked or failed in the recorded history.' : 'Nothing recorded yet.'));
    return box;
  }
  const list = el('div', 'viz-recent act-list');
  for (const e of actState.events) {
    const row = el('div', 'sec-line');
    const k = String(e.kind || '');
    row.append(el('span', `sec-chip${actBad(k) ? ' bad' : actGood(k) ? ' on' : ''}`, ACT_LABELS[k] || k.replace(/_/g, ' ')));
    const bits = [];
    if (e.country && e.country !== 'XX') bits.push(` (${e.country})`);
    if (!e.remote) bits.push(' · home network');
    if (e.method) bits.push(` · by ${e.method}`);
    if (e.path && k !== 'visit') bits.push(` · ${e.path}`);
    if (e.detail) bits.push(` · ${e.detail}`);
    if (e.agent && (k === 'visit' || k === 'login_ok')) bits.push(` · ${e.agent}`);
    row.append(`${secoWhen(e.t)} · `, e.ip ? ipLink(e.ip) : 'address not recorded', bits.join(''));
    list.append(row);
  }
  box.append(list);
  const foot = el('div', 'sec-btns');
  foot.append(el('span', 'hint', `Showing ${actState.events.length}${actState.next ? '' : ' — that\'s everything recorded'}`));
  if (actState.next) {
    const more = el('button', 'btn', actState.loading ? 'Loading…' : 'Load more'); more.type = 'button';
    more.disabled = actState.loading;
    more.addEventListener('click', () => actLoad(true));
    foot.append(more);
  }
  box.append(foot);
  return box;
}
