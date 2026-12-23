'use strict';
/*
 * The Settings page: every option the container has, grouped and explained, editable from the page.
 * Built entirely from what /api/options describes, so a new setting added to options.js on the server
 * appears here with no change to this file. Uses el / api / toast / load / render from app.js.
 */

const setState = {
  data: null, loading: false, error: '', group: '', advanced: false, dirty: new Map(), saving: false, saved: '',
  tested: new Map(), // channel -> what the last Send test said
};

async function setLoad(force) {
  if (setState.loading) return;
  if (!force && setState.data) return;
  setState.loading = true;
  try { setState.data = await api('GET', 'api/options'); setState.error = ''; }
  catch (e) { setState.error = e.message; }
  setState.loading = false;
  render();
}

// A switch, a menu or a button: redraw the whole page, nothing is being typed into.
const setMark = (key, value) => { setState.dirty.set(key, value); render(); };

const setDirtyIn = (g) => [...setState.dirty.keys()].filter((k) => g.options.some((o) => o.key === k)).length;
const setSaveLabel = () => (setState.saving ? 'Saving…'
  : `Save${setState.dirty.size ? ` ${setState.dirty.size} change${setState.dirty.size === 1 ? '' : 's'}` : ''}`);

function setResetButton(o) {
  const rst = el('button', 'btn small set-reset', 'Reset'); rst.type = 'button';
  rst.title = 'Forget what was set here and use the container variable, or the built-in default';
  rst.addEventListener('click', () => setMark(o.key, null));
  return rst;
}

/*
 * Typing in a box. Redrawing the page here would replace the very box being typed in, so it would lose
 * focus after every letter. Instead only the bits that depend on it are updated in place: this setting's
 * "unsaved" tag and Reset button, the count on its tab, and the save bar.
 */
function setTyped(o, value, row) {
  setState.dirty.set(o.key, value);
  setState.saved = '';
  const head = row.querySelector('.set-head');
  if (head && !head.querySelector('.set-tag.changed')) {
    for (const t of head.querySelectorAll('.set-tag')) if (t.textContent === 'from the container') t.remove();
    head.querySelector('.set-label').after(el('span', 'set-tag changed', 'unsaved'));
  }
  const controls = row.querySelector('.set-control');
  if (controls && !controls.querySelector('.set-reset')) controls.insertBefore(setResetButton(o), controls.querySelector('.set-testbtn'));
  const box = row.closest('.set-box');
  if (!box || !setState.data) return;
  for (const b of box.querySelectorAll('.set-tab')) {
    const g = setState.data.groups.find((x) => x.id === b.dataset.group);
    const n = g ? setDirtyIn(g) : 0;
    let dot = b.querySelector('.set-dot');
    if (n && !dot) { dot = el('span', 'set-dot'); b.append(dot); }
    if (dot) { if (n) dot.textContent = String(n); else dot.remove(); }
  }
  const save = box.querySelector('.set-save .btn.primary');
  if (save) { save.textContent = setSaveLabel(); save.disabled = !setState.dirty.size || setState.saving; }
  const undo = box.querySelector('.set-discard');
  if (undo) undo.disabled = !setState.dirty.size;
  const said = box.querySelector('.set-save .hint');
  if (said) said.remove();
}

async function setSave() {
  if (!setState.dirty.size || setState.saving) return;
  setState.saving = true;
  render();
  try {
    const patch = Object.fromEntries(setState.dirty);
    const r = await api('PUT', 'api/options', { options: patch });
    setState.data = r;
    setState.dirty.clear();
    setState.saved = r.changed.length
      ? `Saved ${r.changed.length} setting${r.changed.length === 1 ? '' : 's'}.${r.needsRestart.length ? ' Some need a container restart (below).' : ''}`
      : 'Nothing had changed.';
    toast(setState.saved);
    await load(true); // the page itself may look different now
  } catch (e) { setState.saved = ''; toast(e.message); setState.error = e.message; }
  setState.saving = false;
  render();
}

/*
 * Send a test alert through one channel. Only offered on the setting that completes that channel, and only
 * once it is actually set up on the server — an unsaved box cannot be tested, since the server sends it.
 */
async function setTest(channel, btn, out) {
  btn.disabled = true;
  const was = btn.textContent;
  btn.textContent = 'Sending…';
  out.className = 'set-test';
  out.textContent = '';
  try {
    const r = await api('POST', 'api/notify/test', { channel });
    const said = r.results[channel] || 'no answer';
    setState.tested.set(channel, said);
    out.textContent = said === 'sent' ? 'Sent — check that it arrived.' : said;
    out.className = `set-test${said === 'sent' ? ' ok' : ' bad'}`;
  } catch (e) {
    out.textContent = e.message;
    out.className = 'set-test bad';
  }
  btn.textContent = was;
  btn.disabled = false;
}

// One control. `o` is the option as the server described it; `active` lists the alert channels that
// are currently set up on the server.
function setField(o, active) {
  const row = el('div', `set-row${o.advanced ? ' is-advanced' : ''}`);
  const head = el('div', 'set-head');
  const id = `opt-${o.key}`;
  const label = el('label', 'set-label', o.label);
  label.htmlFor = id;
  head.append(label);
  // Settings the container needs from its Unraid template: shown, not editable here.
  if (o.locked) {
    head.append(el('span', 'set-tag', 'Unraid template only'));
    row.append(head);
    const shown = o.secret ? (o.isSet ? 'set (hidden)' : 'not set') : (o.value === null || o.value === '' ? '(blank)' : String(o.value));
    const locked = el('div', 'set-control');
    locked.append(el('code', null, shown));
    row.append(locked);
    row.append(el('p', 'set-help', `${o.help ? `${o.help} ` : ''}To change it, edit the template and restart the container.`));
    return row;
  }
  if (setState.dirty.has(o.key)) head.append(el('span', 'set-tag changed', 'unsaved'));
  else if (o.source === 'container') head.append(el('span', 'set-tag', 'from the container'));
  if (o.restart) head.append(el('span', 'set-tag', 'needs a restart'));
  row.append(head);

  const controls = el('div', 'set-control');
  const current = setState.dirty.has(o.key) ? setState.dirty.get(o.key) : o.value;

  if (o.type === 'bool') {
    const cb = el('input'); cb.type = 'checkbox'; cb.id = id; cb.checked = current === true;
    cb.addEventListener('change', () => setMark(o.key, cb.checked));
    const wrap = el('label', 'set-switch');
    wrap.append(cb, el('span', null, cb.checked ? 'On' : 'Off'));
    wrap.htmlFor = id;
    controls.append(wrap);
  } else if (o.type === 'select') {
    const sel = el('select'); sel.id = id;
    for (const [val, text] of o.choices) {
      const op = el('option', null, text); op.value = val;
      if (String(current || '') === val) op.selected = true;
      sel.append(op);
    }
    sel.addEventListener('change', () => setMark(o.key, sel.value));
    controls.append(sel);
  } else if (o.secret) {
    const inp = el('input'); inp.type = 'password'; inp.id = id; inp.autocomplete = 'new-password';
    inp.placeholder = o.isSet ? 'stored — type to replace' : 'not set';
    if (setState.dirty.has(o.key)) inp.value = String(setState.dirty.get(o.key) || '');
    inp.addEventListener('input', () => setTyped(o, inp.value, row));
    controls.append(inp);
    if (o.isSet) {
      const clr = el('button', 'btn small', 'Clear'); clr.type = 'button';
      clr.addEventListener('click', () => setMark(o.key, ''));
      controls.append(clr);
    }
  } else {
    const inp = el('input'); inp.id = id;
    if (o.type === 'number') {
      inp.type = 'number';
      if (o.min !== null) inp.min = String(o.min);
      if (o.max !== null) inp.max = String(o.max);
    } else inp.type = 'text';
    inp.placeholder = o.placeholder || '';
    inp.value = current === null || current === undefined ? '' : String(current);
    inp.addEventListener('input', () => setTyped(o, o.type === 'number' && inp.value === '' ? null : inp.value, row));
    controls.append(inp);
    if (o.unit) controls.append(el('span', 'set-unit', o.unit));
  }

  // Back to whatever the container variable (or the built-in default) says.
  if (o.source === 'page' || setState.dirty.has(o.key)) controls.append(setResetButton(o));
  // A Send test button on the setting that completes an alert channel.
  if (o.test) {
    const ready = active.includes(o.test);
    const t = el('button', 'btn small set-testbtn', 'Send test'); t.type = 'button';
    const out = el('span', 'set-test');
    if (!ready) {
      t.disabled = true;
      t.title = 'Fill this channel in and save first — the test is sent by the server, from what is saved.';
    } else if (setState.dirty.size) {
      t.title = 'Tests use what is saved, not the unsaved changes above.';
    }
    t.addEventListener('click', () => setTest(o.test, t, out));
    controls.append(t, out);
  }
  row.append(controls);
  if (o.help) row.append(el('p', 'set-help', o.help));
  return row;
}

// The login password isn't an ordinary setting (only its hash is kept), so it gets a button here, or the
// reason there isn't one.
function setPassword(a) {
  const row = el('div', 'set-row set-password');
  row.append(el('div', 'set-label', 'Login password'));
  if (!a.loginOn) { row.append(el('p', 'set-help', 'The login is turned off, so there is no password to change.')); return row; }
  if (a.passwordFromEnv) {
    row.append(el('p', 'set-help', 'Your password is set by PASSWORD in the Unraid template. Change it there and press Apply.'));
    return row;
  }
  const b = el('button', 'btn', a.canChangePassword ? 'Change password' : 'Sign in to change password');
  b.type = 'button';
  b.id = 'set-change-pw';
  b.addEventListener('click', () => (a.canChangePassword ? openPwDialog() : signInToChangePw()));
  const ctl = el('div', 'set-control');
  ctl.append(b);
  row.append(ctl, el('p', 'set-help', a.canChangePassword
    ? 'You need the current password. Changing it signs your other devices out.'
    : 'Your home network doesn\'t ask you to sign in, but changing the password does. The form opens once you have signed in.'));
  return row;
}

function settingsBox(d) {
  const box = el('section', 'remote-box set-box');
  box.append(el('h3', 'npm-title', 'Settings'));

  if (setState.error && !setState.data) { box.append(el('p', 'npm-error', setState.error)); return box; }
  if (!setState.data) { setLoad(); box.append(el('p', 'hint', 'Loading settings…')); return box; }

  const data = setState.data;
  box.append(el('p', 'hint', `What you set here is kept in ${data.file}, so you do not have to edit the Unraid template again. Reset on a setting hands it back to the variable (or the built-in default). Settings marked "Unraid template only" are the few the container needs before it can start, so they are changed in the template. The login password is under Signing in and access.`));

  if (data.restartNeeded && data.restartNeeded.length) {
    const warn = el('p', 'set-restart');
    warn.append(el('strong', null, 'Restart the container to finish applying: '), data.restartNeeded.join(', '));
    box.append(warn);
  }

  // Group tabs
  const tabs = el('div', 'set-tabs');
  const groups = data.groups;
  if (!groups.some((g) => g.id === setState.group)) setState.group = groups[0].id;
  for (const g of groups) {
    const b = el('button', `btn set-tab${g.id === setState.group ? ' on' : ''}`, g.title);
    b.type = 'button';
    b.dataset.group = g.id;
    const n = setDirtyIn(g);
    if (n) b.append(el('span', 'set-dot', String(n)));
    b.addEventListener('click', () => { setState.group = g.id; render(); });
    tabs.append(b);
  }
  box.append(tabs);

  const g = groups.find((x) => x.id === setState.group);
  if (g.help) box.append(el('p', 'hint', g.help));

  const shown = g.options.filter((o) => setState.advanced || !o.advanced);
  const active = (d.notify && d.notify.channels) || [];
  const list = el('div', 'set-list');
  if (g.id === 'security') list.append(setPassword(d.auth || {}));
  for (const o of shown) list.append(setField(o, active));
  box.append(list);

  const hiddenCount = g.options.length - shown.length;
  const adv = el('div', 'sec-btns');
  const at = el('button', 'btn', setState.advanced ? 'Hide advanced settings' : `Show advanced settings${hiddenCount ? ` (${hiddenCount} more here)` : ''}`);
  at.type = 'button';
  at.addEventListener('click', () => { setState.advanced = !setState.advanced; render(); });
  adv.append(at);
  box.append(adv);

  // Save bar
  const bar = el('div', 'set-save');
  const save = el('button', 'btn primary', setSaveLabel());
  save.type = 'button';
  save.disabled = !setState.dirty.size || setState.saving;
  save.addEventListener('click', setSave);
  const undo = el('button', 'btn set-discard', 'Discard changes'); undo.type = 'button';
  undo.disabled = !setState.dirty.size;
  undo.addEventListener('click', () => { setState.dirty.clear(); setState.saved = ''; render(); });
  bar.append(save, undo);
  if (setState.saved && !setState.dirty.size) bar.append(el('span', 'hint', setState.saved));
  if (setState.error) bar.append(el('span', 'npm-error', setState.error));
  box.append(bar);
  return box;
}
