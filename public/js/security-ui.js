'use strict';
/* Edit-mode "Security" panel: alerts, two-factor sign-in and the activity log. Uses helpers from app.js (el, api, toast, render). */

const secState = { rows: null, loading: false, error: '', busy: false, showAll: false, test: '' };

// Google buries this page several menus deep, so link straight to it wherever an app password is mentioned.
// No /u/<n>/ in the address: Google sends each visitor to whichever account they are signed in with.
const APP_PASSWORD_URL = 'https://myaccount.google.com/apppasswords';
function appPasswordLink(text = 'Google app passwords') {
  const a = el('a', 'app-pw-link', text);
  a.href = APP_PASSWORD_URL;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

async function secLoadActivity() {
  secState.loading = true;
  try { secState.rows = (await api('GET', 'api/activity')).events; secState.error = ''; }
  catch (e) { secState.error = e.message; }
  secState.loading = false;
  render();
}

const SEC_LABELS = {
  login_ok: 'Signed in', login_fail: 'Failed sign-in', lockout: 'Locked out', logout: 'Signed out',
  login_new_country: 'New country', lockout_lifted: 'Lockout lifted', password_changed: 'Password changed', twofa_changed: 'Two-factor changed',
  recovery_used: 'Recovery code used', geo_blocked: 'Blocked by country', edit_blocked: 'Edit refused (remote)',
  uptime_down: 'Address down', uptime_up: 'Address back', container_stopped: 'Container stopped',
  update_available: 'Update available', npm_created: 'NPM hosts created', npm_removed: 'NPM hosts removed', npm_renamed: 'Address renamed', cloudflare_changed: 'Cloudflare changed',
};
const SEC_BAD = new Set(['login_fail', 'lockout', 'geo_blocked', 'edit_blocked', 'uptime_down', 'recovery_used', 'login_new_country', 'container_stopped']);

function securityBox(d) {
  const n = d.notify;
  if (!n) return document.createDocumentFragment();
  const box = el('section', 'remote-box sec-box');
  box.append(el('h3', 'npm-title', 'Security'));

  /* ---- alerts ---- */
  box.append(el('h4', null, 'Alerts'));
  const line = el('div', 'sec-line');
  if (n.channels.length) {
    line.append('Sending to:');
    for (const c of n.channels) line.append(el('span', 'sec-chip on', c));
    if (n.channels.includes('email')) {
      const h = el('span', 'hint', ' Gmail needs an app password, not your normal one — ');
      h.append(appPasswordLink('create one'), '.');
      line.append(h);
    }
  } else {
    line.append(el('span', null, 'No alert channel is set up. Add one of NOTIFY_NTFY_URL, NOTIFY_GOTIFY_URL + NOTIFY_GOTIFY_TOKEN, NOTIFY_DISCORD_WEBHOOK, NOTIFY_WEBHOOK_URL, or email (NOTIFY_SMTP_HOST + NOTIFY_EMAIL_TO) to this container (they hold secrets, so they live in the container settings).'));
  }
  box.append(line);
  const chosen = new Set(n.chosen);
  const grid = el('div', 'sec-events');
  for (const c of n.catalog) {
    const lab = el('label');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = chosen.has(c.id);
    cb.addEventListener('change', () => {
      if (cb.checked) chosen.add(c.id); else chosen.delete(c.id);
      act(() => api('PUT', 'api/notify', { events: [...chosen] }));
    });
    lab.append(cb, c.label);
    grid.append(lab);
  }
  box.append(grid);
  if (n.channels.length) {
    const b = el('div', 'sec-btns');
    const t = el('button', 'btn', 'Send a test alert'); t.type = 'button';
    const out = el('p', 'sec-result'); out.setAttribute('role', 'status'); out.hidden = true;
    t.addEventListener('click', async () => {
      t.disabled = true;
      let bad = false;
      let text;
      try {
        const r = await api('POST', 'api/notify/test', {});
        text = Object.entries(r.results).map(([k, v]) => `${k}: ${v}`).join('\n');
        bad = Object.values(r.results).some((v) => v !== 'sent');
      } catch (e) { text = e.message; bad = true; }
      out.textContent = text; out.hidden = false; out.classList.toggle('bad', bad);
      // A Gmail login failure is almost always the app-password one, so offer the page right there.
      if (bad && /app password|app-specific/i.test(text)) { out.append(' '); out.append(appPasswordLink('Create an app password')); }
      toast(text);
      t.disabled = false;
    });
    b.append(t); box.append(b, out);
  }

  /* ---- signing in ---- */
  const a = d.auth || {};
  const ses = a.session || {};
  if (a.loginOn) {
    box.append(el('h4', null, 'Signing in'));
    const never = (n) => (n ? `after ${n} minutes idle` : 'never');
    const line = el('div', 'sec-line');
    line.append(el('span', `sec-chip${ses.requireLoginLan ? ' on' : ''}`, ses.requireLoginLan ? 'login on your network' : 'no login on your network'));
    line.append(`Signs you out ${never(ses.lanMinutes)} at home and ${never(ses.remoteMinutes)} from the internet.`);
    box.append(line);
    const hint = el('p', 'hint');
    hint.append('Change these under ');
    const lk = el('a', 'app-pw-link', 'Settings → Signing in and access'); lk.href = '#';
    lk.addEventListener('click', (e) => { e.preventDefault(); toggleSettings(true); setState.group = 'security'; render(); });
    hint.append(lk, '.');
    box.append(hint);
    if (!a.signedIn) {
      const si = el('p', 'hint');
      si.append('You are not signed in (your network does not require it). ');
      const link = el('a', 'app-pw-link', 'Sign in'); link.href = 'login';
      si.append(link, ' to change the password or set up an authenticator.');
      box.append(si);
    }
  }

  /* ---- two-factor ---- */
  const tfa = a.totp || {};
  if (a.enabled) {
    box.append(el('h4', null, 'Authenticator sign-in'));
    const l2 = el('div', 'sec-line');
    l2.append(el('span', `sec-chip${tfa.on ? ' on' : ''}`, tfa.on ? 'On' : 'Off'));
    if (tfa.on) l2.append(`You can sign in with your password, or with a code from your authenticator app instead. ${tfa.recoveryLeft} recovery code${tfa.recoveryLeft === 1 ? '' : 's'} left.`);
    else l2.append('Adds a code from an authenticator app (Google Authenticator, Aegis, 1Password…) on top of your password.');
    box.append(l2);
    if (tfa.canManage) {
      const b = el('div', 'sec-btns');
      if (!tfa.on) { const x = el('button', 'btn primary', 'Set up…'); x.type = 'button'; x.addEventListener('click', tfaSetup); b.append(x); }
      else {
        const r = el('button', 'btn', 'New recovery codes…'); r.type = 'button'; r.addEventListener('click', () => tfaReauth('recovery'));
        const o = el('button', 'btn', 'Turn off…'); o.type = 'button'; o.addEventListener('click', () => tfaReauth('disable'));
        b.append(r, o);
      }
      box.append(b);
    } else box.append(el('p', 'hint', 'Two-factor can be changed from your home network after signing in with the password.'));
  }

  /* ---- activity ---- */
  box.append(el('h4', null, 'Recent activity'));
  const bar = el('div', 'sec-btns');
  const rf = el('button', 'btn', secState.loading ? 'Loading…' : (secState.rows ? 'Refresh' : 'Show activity')); rf.type = 'button';
  rf.disabled = secState.loading; rf.addEventListener('click', secLoadActivity);
  bar.append(rf); box.append(bar);
  if (secState.error) box.append(el('p', 'npm-error', secState.error));
  if (secState.rows) {
    if (!secState.rows.length) box.append(el('p', 'hint', 'Nothing recorded yet.'));
    else {
      const wrap = el('div', 'sec-log-wrap');
      const tbl = el('table', 'sec-log');
      const head = el('tr'); for (const h of ['When', 'What', 'From', 'Details']) head.append(el('th', null, h));
      tbl.append(head);
      const rows = secState.showAll ? secState.rows : secState.rows.slice(0, 40);
      for (const e of rows) {
        const tr = el('tr', SEC_BAD.has(e.type) ? 'bad' : (e.type === 'login_ok' ? 'good' : ''));
        const where = e.remote && e.country && e.country !== 'XX' ? `(${e.country})` : (e.ip && !e.remote ? '(home network)' : '');
        const from = el('td');
        if (e.ip) from.append(ipLink(e.ip));
        if (where) from.append(e.ip ? ` ${where}` : where);
        tr.append(el('td', null, new Date(e.t).toLocaleString()), el('td', null, SEC_LABELS[e.type] || e.type), from, el('td', null, e.detail || ''));
        tbl.append(tr);
      }
      wrap.append(tbl); box.append(wrap);
      if (!secState.showAll && secState.rows.length > 40) {
        const more = el('button', 'btn', `Show all ${secState.rows.length}`); more.type = 'button';
        more.addEventListener('click', () => { secState.showAll = true; render(); });
        const b2 = el('div', 'sec-btns'); b2.append(more); box.append(b2);
      }
    }
  }
  if (!secState.rows && !secState.loading && !secState.error) secLoadActivity();
  return box;
}

/* ---------------------------------------------------------------- two-factor dialog */

function tfaOpen(title, nodes) {
  const dlg = document.getElementById('tfa-dialog');
  const body = document.getElementById('tfa-body');
  document.getElementById('tfa-title').textContent = title;
  body.replaceChildren(...nodes);
  if (!dlg.open) dlg.showModal();
}
const tfaClose = () => { const d = document.getElementById('tfa-dialog'); if (d.open) d.close(); render(); };

function tfaButtons(items) {
  const row = el('div', 'dialog-actions');
  row.append(el('span', 'spacer'));
  for (const [text, cls, fn] of items) { const b = el('button', `btn ${cls || ''}`, text); b.type = 'button'; b.addEventListener('click', fn); row.append(b); }
  return row;
}
function tfaField(label, attrs) {
  const l = el('label', null, label); const i = el('input');
  for (const [k, v] of Object.entries(attrs || {})) i.setAttribute(k, v);
  l.append(i); return [l, i];
}
function tfaErr() { const p = el('p', 'error'); p.hidden = true; p.setAttribute('role', 'alert'); return p; }

function qrSvg(rows) {
  const ns = 'http://www.w3.org/2000/svg', n = rows.length, q = 4;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + q * 2} ${n + q * 2}`);
  svg.setAttribute('class', 'tfa-qr'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR code for your authenticator app');
  svg.setAttribute('shape-rendering', 'crispEdges');
  let dpath = '';
  rows.forEach((r, y) => { for (let x = 0; x < n; x++) if (r[x] === '1') dpath += `M${x + q} ${y + q}h1v1h-1z`; });
  const bg = document.createElementNS(ns, 'rect'); bg.setAttribute('width', n + q * 2); bg.setAttribute('height', n + q * 2); bg.setAttribute('fill', '#fff');
  const p = document.createElementNS(ns, 'path'); p.setAttribute('d', dpath); p.setAttribute('fill', '#000');
  svg.append(bg, p);
  return svg;
}

async function tfaSetup() {
  try {
    const r = await api('POST', 'api/2fa/setup');
    const err = tfaErr();
    const [lab, code] = tfaField('Code from the app', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', placeholder: '123456' });
    const go = async () => {
      err.hidden = true;
      try { const e = await api('POST', 'api/2fa/enable', { code: code.value }); tfaCodes(e.recovery, 'Two-factor is on'); load(); }
      catch (ex) { err.textContent = ex.message; err.hidden = false; }
    };
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    tfaOpen('Set up two-factor', [
      el('p', 'hint', '1. Scan this with your authenticator app (or type the key in by hand).'),
      qrSvg(r.qr), el('div', 'tfa-key', r.secret),
      el('p', 'hint', '2. Type the 6-digit code it shows to finish.'),
      lab, err, tfaButtons([['Cancel', '', tfaClose], ['Turn on', 'primary', go]]),
    ]);
    code.focus();
  } catch (e) { toast(e.message); }
}

function tfaCodes(codes, title) {
  const grid = el('div', 'tfa-codes');
  for (const c of codes) grid.append(el('span', null, c));
  tfaOpen(title, [
    el('p', 'hint', 'Save these recovery codes somewhere safe (a password manager). Each works once if you lose your phone. They are not shown again.'),
    grid,
    tfaButtons([
      ['Copy', '', async () => { try { await navigator.clipboard.writeText(codes.join('\n')); toast('Copied'); } catch { toast('Could not copy'); } }],
      ['I saved them', 'primary', () => { tfaClose(); load(); }],
    ]),
  ]);
}

function tfaReauth(kind) {
  const err = tfaErr();
  const [pl, pw] = tfaField('Password', { type: 'password', autocomplete: 'current-password' });
  const [cl, code] = tfaField('Code from the app (or a recovery code)', { autocomplete: 'one-time-code', maxlength: '40' });
  const go = async () => {
    err.hidden = true;
    try {
      const r = await api('POST', kind === 'disable' ? 'api/2fa/disable' : 'api/2fa/recovery', { password: pw.value, code: code.value });
      if (kind === 'disable') { tfaClose(); toast('Two-factor turned off'); load(); } else { tfaCodes(r.recovery, 'New recovery codes'); load(); }
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  tfaOpen(kind === 'disable' ? 'Turn off two-factor' : 'New recovery codes', [
    el('p', 'hint', kind === 'disable' ? 'Confirm it is you to turn two-factor off.' : 'The old recovery codes stop working.'),
    pl, cl, err, tfaButtons([['Cancel', '', tfaClose], [kind === 'disable' ? 'Turn off' : 'Make new codes', 'primary', go]]),
  ]);
  pw.focus();
}
