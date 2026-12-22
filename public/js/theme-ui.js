'use strict';
/* Theme picker / editor panel and the light-dark toggle. Uses Theme (theme.js) and api()/load()/toast helpers from app.js. */

let themeData = { themes: [], theme: '', mode: 'auto' };
let lastApplied = '';
let draft = null;       // theme being edited (unsaved), or null
let draftDirty = false;

const tpPanel = () => document.getElementById('theme-panel');
const themeBusy = () => !!draft || tilesDirty();

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}

/* ------------------------------------------------------------ sync with server data */

function themeSync(d) {
  themeData = { themes: d.themes || [], theme: d.theme || '', mode: d.mode || 'auto' };
  Theme.mode.setServerDefault(themeData.mode);
  const btn = document.getElementById('theme-btn');
  if (btn) btn.hidden = !!d.readOnly;
  if (draft) return; // never replace what's being edited
  const t = Theme.resolve(themeData.theme || 'default', themeData.themes);
  const key = JSON.stringify(t);
  if (key !== lastApplied) { lastApplied = key; Theme.apply(t, { cache: true }); }
  if (!tpPanel().hidden) renderBrowse();
}

const activeTheme = () => Theme.resolve(themeData.theme || 'default', themeData.themes);

/* ------------------------------------------------------------ mode toggle */

function syncModeButton() {
  const b = document.getElementById('mode-toggle');
  if (!b) return;
  const dark = Theme.mode.effective() === 'dark';
  b.textContent = dark ? '☀' : '☾';
  b.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-pressed', String(dark));
  document.querySelectorAll('#tp-mode button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.m === Theme.mode.pref())));
  if (draft) syncColorInputs();
}

/* ------------------------------------------------------------ browse view */

function swatch(t) {
  const m = Theme.mode.effective();
  const p = t[m] || {};
  const d = Theme.BUILTIN[0][m];
  return h('span', { class: 'tp-swatch' },
    [p.bg || d.bg, p.surface || d.surface, p.accent || d.accent, p.text || d.text].map((c) => h('i', { style: `background:${c}` })));
}

function renderBrowse() {
  const box = document.getElementById('tp-presets');
  box.replaceChildren();
  const cur = themeData.theme || 'default';
  const card = (t, custom) => h('button', {
    type: 'button', class: 'tp-card', 'aria-pressed': String(t.id === cur), title: custom ? 'Custom theme' : 'Built-in theme',
    onclick: () => chooseTheme(t.id),
  }, swatch(t), t.name + (custom ? ' ★' : ''));
  for (const t of Theme.BUILTIN) box.append(card(t, false));
  for (const t of themeData.themes) box.append(card(t, true));
  document.getElementById('tp-edit-btn').textContent = themeData.themes.some((t) => t.id === cur) ? 'Edit this theme' : 'Customize…';
}

async function chooseTheme(id) {
  Theme.apply(Theme.resolve(id, themeData.themes), { cache: true }); // instant
  lastApplied = JSON.stringify(Theme.resolve(id, themeData.themes));
  themeData.theme = id === 'default' ? '' : id;
  renderBrowse();
  try { await api('PUT', 'api/theme', { active: id }); await load(); } catch (e) { toast(`Couldn't save: ${e.message}`); }
}

/* ------------------------------------------------------------ edit view */

const REQ_COLORS = [['bg', 'Page'], ['surface', 'Tiles'], ['text', 'Text'], ['muted', 'Muted text'], ['border', 'Borders'], ['accent', 'Accent']];
const OPT_COLORS = [['bg2', 'Page gradient to'], ['titleColor', 'Title colour'], ['groupColor', 'Group heading']];
const colorInputs = {};

function livePreview() { draftDirty = true; Theme.apply(draft); }

function colorField(key, label, optional) {
  const mode = () => Theme.mode.effective();
  const inp = h('input', { type: 'color', 'aria-label': label });
  const clear = h('button', { type: 'button', class: 'icon-btn', title: 'Not set', style: 'width:100%', onclick: () => {
    delete draft[mode()][key]; inp.dataset.unset = '1'; clear.textContent = 'Off'; livePreview();
  } }, 'Off');
  inp.addEventListener('input', () => {
    draft[mode()][key] = inp.value; delete inp.dataset.unset; clear.textContent = 'Off'; livePreview();
  });
  colorInputs[key] = { inp, clear, optional };
  const wrap = h('label', {}, label, inp, optional ? clear : null);
  return wrap;
}

function syncColorInputs() {
  const p = draft[Theme.mode.effective()] || {};
  for (const [k, { inp, clear, optional }] of Object.entries(colorInputs)) {
    inp.value = p[k] || (optional ? '#888888' : Theme.BUILTIN[0][Theme.mode.effective()][k]);
    if (optional) { clear.style.opacity = p[k] ? '1' : '.5'; clear.textContent = p[k] ? 'Off' : 'Not set'; }
  }
}

function range(key, label, min, max, unit) {
  const val = h('span', { class: 'tp-val' });
  const inp = h('input', { type: 'range', min, max, step: 1 });
  const sync = () => { inp.value = draft.common[key] ?? Theme.COMMON_DEFAULTS[key]; val.textContent = inp.value + unit; };
  inp.addEventListener('input', () => { draft.common[key] = Number(inp.value); val.textContent = inp.value + unit; livePreview(); });
  sync();
  return { el: h('label', {}, h('span', {}, label, val), inp), sync };
}

function select(key, label, opts) {
  const sel = h('select', {}, opts.map(([v, t]) => h('option', { value: v }, t)));
  const sync = () => { sel.value = draft.common[key] ?? Theme.COMMON_DEFAULTS[key]; };
  sel.addEventListener('change', () => { draft.common[key] = sel.value; livePreview(); });
  sync();
  return { el: h('label', {}, label, sel), sync };
}

function startEdit(base, isImport) {
  const cur = base || activeTheme();
  const def = Theme.BUILTIN[0];
  const full = (m) => {
    const o = { ...def[m] };
    delete o.bg2; delete o.titleColor; delete o.groupColor;
    return { ...o, ...(cur[m] || {}) };
  };
  draft = {
    id: isImport ? undefined : (themeData.themes.some((t) => t.id === cur.id) ? cur.id : undefined),
    name: isImport ? cur.name : (themeData.themes.some((t) => t.id === cur.id) ? cur.name : `${cur.name} copy`),
    light: full('light'), dark: full('dark'), common: { ...Theme.COMMON_DEFAULTS, ...(cur.common || {}) },
  };
  draftDirty = !!isImport;
  buildEditor();
  document.getElementById('tp-browse').hidden = true;
  document.getElementById('tp-tabs').hidden = true; // one thing at a time while a theme is being edited
  document.getElementById('tp-edit').hidden = false;
  document.getElementById('tp-delete').hidden = !draft.id;
  Theme.apply(draft);
}

function buildEditor() {
  const body = document.getElementById('tp-edit-body');
  body.replaceChildren();
  for (const k of Object.keys(colorInputs)) delete colorInputs[k];

  const name = h('input', { type: 'text', maxlength: 40, value: draft.name, 'aria-label': 'Theme name' });
  name.addEventListener('input', () => { draft.name = name.value; draftDirty = true; });
  body.append(h('label', { class: 'tp-one' }, 'Theme name', name));

  body.append(h('div', { class: 'tp-sec' }, 'Colours'),
    h('p', { class: 'hint' }, 'These are for the mode you’re viewing now. Use the ☀/☾ button to edit the other mode.'),
    h('div', { class: 'tp-fields' }, REQ_COLORS.map(([k, l]) => colorField(k, l, false)), OPT_COLORS.map(([k, l]) => colorField(k, l, true))));
  syncColorInputs();

  const syncs = [];
  const add = (r) => { syncs.push(r.sync); return r.el; };
  body.append(h('div', { class: 'tp-sec' }, 'Shape & type'), h('div', { class: 'tp-fields' },
    add(range('radius', 'Corner radius', 0, 32, 'px')),
    add(range('borderWidth', 'Border width', 0, 4, 'px')),
    add(select('shadow', 'Shadow', [['none', 'None'], ['soft', 'Soft'], ['strong', 'Strong']])),
    add(select('density', 'Spacing', [['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']])),
    add(select('font', 'Font', [['system', 'System'], ['rounded', 'Rounded'], ['serif', 'Serif'], ['mono', 'Monospace']])),
    add(range('titleSize', 'Title size', 14, 48, 'px'))));

  body.append(h('div', { class: 'tp-sec' }, 'Glass tiles'), h('div', { class: 'tp-fields' },
    add(range('tileOpacity', 'Tile opacity', 20, 100, '%')),
    add(range('tileBlur', 'Tile blur', 0, 30, 'px'))),
    h('p', { class: 'hint' }, 'Lower the opacity and add blur to see a background image through the tiles.'));

  // background
  const prev = h('div', { class: 'tp-bgprev', id: 'tp-bgprev' });
  const url = h('input', { type: 'text', placeholder: 'https://… or upload below', maxlength: 2000, value: draft.common.bgImage || '', 'aria-label': 'Background image address' });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
  const showPrev = () => { prev.style.backgroundImage = draft.common.bgImage ? `url("${draft.common.bgImage}")` : ''; };
  url.addEventListener('change', () => { draft.common.bgImage = url.value.trim(); showPrev(); livePreview(); });
  file.addEventListener('change', async () => {
    const f = file.files[0]; file.value = '';
    if (!f) return;
    try {
      const r = await fetch('api/backgrounds', { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.statusText);
      draft.common.bgImage = j.url; url.value = j.url; showPrev(); livePreview();
    } catch (e) { toast(`Upload failed: ${e.message}`); }
  });
  const rm = h('button', { type: 'button', class: 'btn', onclick: () => { draft.common.bgImage = ''; url.value = ''; showPrev(); livePreview(); } }, 'Remove');
  body.append(h('div', { class: 'tp-sec' }, 'Background image'), prev,
    h('div', { class: 'tp-row' }, h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Upload image…'), rm, file),
    h('label', { class: 'tp-one' }, 'Or an image address', url),
    h('div', { class: 'tp-fields' },
      add(select('bgSize', 'Fit', [['cover', 'Fill screen'], ['contain', 'Fit inside'], ['tile', 'Tile']])),
      add(range('bgDim', 'Fade into page colour', 0, 90, '%')),
      add(range('bgBlur', 'Blur', 0, 30, 'px'))));
  showPrev();

  const css = h('textarea', { rows: 5, spellcheck: 'false', maxlength: 8000, placeholder: '.tile { text-transform: capitalize }', 'aria-label': 'Custom CSS' });
  css.value = draft.common.customCss || '';
  css.addEventListener('input', () => { draft.common.customCss = css.value; livePreview(); });
  body.append(h('div', { class: 'tp-sec' }, 'Custom CSS'), h('label', { class: 'tp-one' }, 'Anything else — applied on top of the theme', css),
    h('p', { class: 'hint' }, 'Advanced. CSS can load images from other sites, so only paste CSS you trust.'));
  body._syncs = syncs;
}

function endEdit() {
  draft = null; draftDirty = false;
  document.getElementById('tp-browse').hidden = false;
  document.getElementById('tp-tabs').hidden = false;
  document.getElementById('tp-edit').hidden = true;
  Theme.apply(activeTheme());
  lastApplied = JSON.stringify(activeTheme());
  renderBrowse();
  load();
}

async function saveDraft() {
  const body = { name: (draft.name || '').trim(), light: draft.light, dark: draft.dark, common: draft.common };
  if (!body.name) { toast('Give the theme a name'); return; }
  try {
    let id = draft.id;
    if (id) await api('PUT', `api/themes/${encodeURIComponent(id)}`, body);
    else id = (await api('POST', 'api/themes', body)).id;
    await api('PUT', 'api/theme', { active: id });
    draft = null; draftDirty = false;
    document.getElementById('tp-browse').hidden = false;
    document.getElementById('tp-tabs').hidden = false;
    document.getElementById('tp-edit').hidden = true;
    await load();
    toast('Theme saved');
  } catch (e) { toast(`Couldn't save: ${e.message}`); }
}

async function deleteDraft() {
  if (!draft || !draft.id || !confirm(`Delete the theme “${draft.name}”?`)) return;
  try { await api('DELETE', `api/themes/${encodeURIComponent(draft.id)}`); draft = null; draftDirty = false; endEdit(); } catch (e) { toast(`Couldn't delete: ${e.message}`); }
}

function discardDraft() {
  if (draftDirty && !confirm('Discard your unsaved changes?')) return;
  endEdit();
}

/* ------------------------------------------------------------ import / export */

function exportTheme() {
  const t = activeTheme();
  const out = { name: t.name, light: t.light, dark: t.dark, common: t.common || {} };
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })), download: `${t.name.replace(/[^\w-]+/g, '_')}.theme.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importTheme(file) {
  try {
    const j = JSON.parse(await file.text());
    if (!j || typeof j !== 'object' || !j.name || (!j.light && !j.dark)) throw new Error('not a theme file');
    startEdit({ name: String(j.name).slice(0, 40), light: j.light || {}, dark: j.dark || {}, common: j.common || {} }, true);
  } catch (e) { toast(`Couldn't import: ${e.message}`); }
}

/* ------------------------------------------------------------ panel open/close + wiring */

function openPanel() {
  tpPanel().hidden = false;
  document.getElementById('theme-btn').setAttribute('aria-expanded', 'true');
  renderBrowse(); syncModeButton();
  tilesTab(false);
}

function closePanel() {
  if (draft) { if (draftDirty && !confirm('Discard your unsaved changes?')) return; endEdit(); }
  if (!tilesClose()) return;
  tpPanel().hidden = true;
  document.getElementById('theme-btn').setAttribute('aria-expanded', 'false');
}

function initThemeUI() {
  document.getElementById('mode-toggle').addEventListener('click', () => Theme.mode.toggle());
  window.addEventListener('uh-mode', syncModeButton);
  document.querySelectorAll('#tp-mode button').forEach((b) => b.addEventListener('click', () => Theme.mode.set(b.dataset.m)));
  document.getElementById('theme-btn').addEventListener('click', () => (tpPanel().hidden ? openPanel() : closePanel()));
  document.getElementById('tp-close').addEventListener('click', closePanel);
  document.getElementById('tp-edit-btn').addEventListener('click', () => startEdit());
  document.getElementById('tp-export').addEventListener('click', exportTheme);
  const imp = document.getElementById('tp-import-file');
  document.getElementById('tp-import').addEventListener('click', () => imp.click());
  imp.addEventListener('change', () => { const f = imp.files[0]; imp.value = ''; if (f) importTheme(f); });
  document.getElementById('tp-save').addEventListener('click', saveDraft);
  document.getElementById('tp-discard').addEventListener('click', discardDraft);
  document.getElementById('tp-delete').addEventListener('click', deleteDraft);
  document.getElementById('tp-default').addEventListener('click', async () => {
    try { await api('PUT', 'api/theme', { mode: Theme.mode.pref() }); toast(`Default for new visitors: ${Theme.mode.pref()}`); } catch (e) { toast(e.message); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !tpPanel().hidden && !document.getElementById('editor').open) closePanel();
  });
  initTilesUI();
  syncModeButton();
}
