'use strict';
/*
 * How tiles look: icon size, icon beside or above the text, where the status goes, and so on. It is separate
 * from the colour theme, so changing theme keeps it. app.js builds each tile from tileLookFor(); sizes and
 * arrangement are CSS variables and classes on the group's <ul>, set here. The second half is the Tiles tab
 * of the Theme panel. Uses h() from theme-ui.js and api()/load()/render()/toast from app.js.
 */

// The same defaults as TILE_LOOK in src/server.js (a test compares them).
const TILE_DEFAULTS = {
  arrange: 'beside', align: 'center', width: 0, frame: 'card', iconSize: 42, iconBack: 'rounded',
  name: true, nameSize: 15, nameLines: 1, detail: true, status: 'end', statusText: 'none',
};

const TILE_PRESETS = [
  { id: 'classic', name: 'Classic', look: {} },
  { id: 'large', name: 'Large icons', look: { iconSize: 64, nameSize: 17, status: 'below', statusText: 'state' } },
  { id: 'stacked', name: 'Stacked', look: { arrange: 'above', iconSize: 72, status: 'below', statusText: 'state', nameLines: 2, detail: false } },
  { id: 'launcher', name: 'Launcher', look: { arrange: 'above', iconSize: 72, iconBack: 'none', frame: 'plain', status: 'icon', detail: false, nameSize: 14, nameLines: 2 } },
  { id: 'showcase', name: 'Showcase', look: { arrange: 'above', align: 'left', iconSize: 88, iconBack: 'none', nameSize: 18, status: 'below', statusText: 'uptime', width: 200 } },
  { id: 'icons', name: 'Icons only', look: { arrange: 'above', iconSize: 72, iconBack: 'none', name: false, detail: false, status: 'icon' } },
  { id: 'strip', name: 'Status strip', look: { iconSize: 48, iconBack: 'none', status: 'edge' } },
  { id: 'outline', name: 'Outline', look: { frame: 'outline', iconBack: 'circle', iconSize: 48, status: 'name' } },
];

let tileDraft = null; // the look being tried out (unsaved), or null

const savedLook = () => ({ ...TILE_DEFAULTS, ...((state.data && state.data.tiles) || {}) });
const tileLook = () => tileDraft || savedLook();
const sameLook = (a, b) => Object.keys(TILE_DEFAULTS).every((k) => a[k] === b[k]);
function tilesDirty() { return !!tileDraft && !sameLook(tileDraft, savedLook()); }

// Status next to words needs room, which the dot-only places don't have.
const STATUS_WORDS = ['end', 'above', 'below'];

/*
 * The look for one group. List and Compact are about fitting more in, so they always keep the icon beside
 * the text; Compact also scales sizes down.
 */
function tileLookFor(layout) {
  const l = { ...tileLook() };
  if (layout === 'list' || layout === 'compact') l.arrange = 'beside';
  if (layout === 'compact') {
    l.iconSize = Math.min(44, Math.round(l.iconSize * 2 / 3)); l.nameSize = Math.round(l.nameSize * 9) / 10;
    l.nameLines = 1; l.name = true; l.width = 0;
    if (l.status === 'above' || l.status === 'below') { l.status = 'end'; l.statusText = 'none'; }
  }
  if (layout === 'list') { l.name = true; l.width = 0; }
  if (l.arrange === 'above' && l.status === 'end') l.status = 'corner'; // there is no "end" of a stacked tile
  if (!l.name && l.status === 'name') l.status = 'icon';
  if (!STATUS_WORDS.includes(l.status)) l.statusText = 'none';
  return l;
}

function dressGrid(ul) {
  const layout = ul.dataset.layout;
  const l = tileLookFor(layout);
  const above = l.arrange === 'above';
  ul.className = ['grid', `layout-${layout}`, `tiles-${l.arrange}`, above && l.align === 'left' && 'align-left', `frame-${l.frame}`,
    `ib-${l.iconBack}`, `st-${l.status}`, l.statusText !== 'none' && 'st-words', l.nameLines > 1 && 'name-wrap', !l.name && 'no-name'].filter(Boolean).join(' ');
  const auto = above ? Math.max(l.iconSize + 44, l.name ? Math.round(l.nameSize * 9) : 0, l.detail ? 150 : 0) : 230 + Math.max(0, l.iconSize - 42) + Math.max(0, l.nameSize - 15) * 8 + (l.status === 'end' && l.statusText !== 'none' ? 80 : 0);
  // On a phone, three stacked tiles or two side-by-side ones should fit across.
  const phone = above ? Math.min(auto, Math.max(l.iconSize + 28, l.name ? Math.round(l.nameSize * 6.8) : 0)) : Math.max(160, l.iconSize + 118) + (l.status === 'end' && l.statusText !== 'none' ? 110 : 0);
  const set = (k, v) => ul.style.setProperty(k, v);
  set('--icon', `${l.iconSize}px`);
  set('--name', `${l.nameSize}px`);
  set('--name-lines', l.nameLines);
  set('--tile-w', `${l.width || auto}px`);
  set('--tile-w-phone', `${l.width || phone}px`);
  set('--tile-w-row', `${l.width || (above ? auto : auto + 20)}px`);
}

function tileGrid(layout) {
  const ul = document.createElement('ul');
  ul.dataset.layout = layout;
  dressGrid(ul);
  return ul;
}

const STATE_WORDS = { running: 'Running', exited: 'Stopped', created: 'Not started', dead: 'Stopped', paused: 'Paused', restarting: 'Restarting', removing: 'Removing' };

// "Up 3 days (healthy)" -> "Up 3 days"; "Exited (0) 2 days ago" -> "Stopped 2 days ago"; trouble is always named.
function statusWords(i, kind) {
  if (i.health === 'unhealthy') return 'Unhealthy';
  if (i.health === 'starting') return 'Starting';
  const word = STATE_WORDS[i.state] || i.state || 'Unknown';
  if (kind !== 'uptime' || !i.status) return word;
  const s = i.status.replace(/\s*\((healthy|unhealthy|health: starting|Paused)\)/i, '').replace(/^Exited \(-?\d+\)/, 'Stopped');
  if (i.state === 'paused') return word;
  return s.replace(/\b(About|Less)\b/, (m) => m.toLowerCase());
}

function tileStatus(i, look) {
  if (look.status === 'none') return null;
  const dot = document.createElement('span');
  dot.className = look.status === 'edge' ? 'edge' : 'dot';
  dot.title = i.status || i.state;
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', statusWords(i, 'state'));
  if (look.statusText === 'none') return dot;
  dot.setAttribute('aria-hidden', 'true');
  return h('span', { class: 'status', title: i.status || i.state }, dot, h('span', { class: 'status-word' }, statusWords(i, look.statusText)));
}

/* ------------------------------------------------------------ the Tiles tab */

const tl = (id) => document.getElementById(id);
let tlSyncs = [];

// Sizes only move CSS variables, so dragging a slider is smooth; anything else rebuilds the tiles.
function tilesPreview(sizesOnly) {
  if (sizesOnly) document.querySelectorAll('ul.grid[data-layout]').forEach(dressGrid);
  else { render(); tilesSample(); }
  tilesSync();
}

function tilesSync() {
  for (const f of tlSyncs) f();
  const dirty = tilesDirty();
  tl('tl-save').disabled = !dirty;
  tl('tl-discard').disabled = !dirty;
}

// On a phone the panel covers the page, so it shows two tiles of its own.
function tilesSample() {
  const box = tl('tl-preview');
  const apps = state.data ? allItems().filter((i) => !i.hidden) : [];
  const pick = [apps.find((i) => i.state === 'running') || apps[0], apps.find((i) => i.kind === 'app' && i.state !== 'running') || apps[1]].filter(Boolean);
  const ul = tileGrid('grid');
  for (const i of pick) ul.append(h('li', {}, tile(i, 'grid')));
  ul.inert = true;
  box.replaceChildren(ul);
}

function tilesSet(patch, sizesOnly) {
  tileDraft = { ...tileLook(), ...patch };
  tilesPreview(sizesOnly);
}

// A small drawing of what a look does, made of the same parts as a tile.
function presetSketch(p) {
  const l = { ...TILE_DEFAULTS, ...p.look };
  const above = l.arrange === 'above';
  const size = Math.round(l.iconSize * (above ? 0.31 : 0.36));
  const dot = () => h('i', { class: 'sk-dot' });
  const icon = h('i', { class: `sk-icon ib-${l.iconBack}`, style: `width:${size}px;height:${size}px` }, l.status === 'icon' ? dot() : null);
  const line = (w, cls) => h('i', { class: `sk-line ${cls || ''}`, style: `width:${w}px` });
  const words = l.statusText !== 'none' ? h('i', { class: 'sk-words' }, dot(), line(12, 'ok')) : dot();
  const text = h('i', { class: 'sk-text' }, l.status === 'name' ? h('i', { class: 'sk-words' }, dot(), line(20)) : l.name ? line(above ? 28 : 26) : null, l.detail ? line(above ? 20 : 18, 'dim') : null, l.status === 'below' ? words : null);
  return h('span', { class: `sk ${above ? 'sk-above' : ''} ${l.align === 'left' ? 'sk-left' : ''} sk-${l.frame}`, 'aria-hidden': 'true' },
    icon, text.childNodes.length ? text : null, l.status === 'end' ? dot() : null, l.status === 'edge' ? h('i', { class: 'sk-edge' }) : null);
}

function tilesBuild() {
  const body = tl('tl-body');
  tlSyncs = [];
  const look = () => tileLook();
  const field = (node, when) => { if (when) tlSyncs.push(() => { node.hidden = !when(look()); }); return node; };

  const seg = (key, label, opts, when) => {
    const btns = opts.map(([v, t]) => h('button', { type: 'button', onclick: () => {
      const patch = { [key]: v };
      if (key === 'arrange' && v === 'above' && look().status === 'end') Object.assign(patch, { status: 'below', statusText: look().statusText === 'none' ? 'state' : look().statusText });
      if (key === 'arrange' && v === 'beside' && look().status === 'corner') patch.status = 'end';
      tilesSet(patch);
    } }, t));
    tlSyncs.push(() => btns.forEach((b, n) => b.setAttribute('aria-pressed', String(look()[key] === opts[n][0]))));
    return field(h('div', { class: 'tl-field wide', role: 'group', 'aria-label': label }, h('span', {}, label), h('div', { class: 'tp-seg' }, btns)), when);
  };
  const slider = (key, label, min, max, step, show, when) => {
    const val = h('span', { class: 'tp-val' });
    const inp = h('input', { type: 'range', min, max, step });
    inp.addEventListener('input', () => { const n = Number(inp.value); tilesSet({ [key]: key === 'width' && n <= min ? 0 : n }, true); });
    tlSyncs.push(() => { const v = look()[key]; inp.value = key === 'width' && !v ? min : v; val.textContent = show(v); inp.setAttribute('aria-valuetext', val.textContent); });
    return field(h('label', { class: 'wide' }, h('span', {}, label, val), inp), when);
  };
  const choice = (key, label, opts, when, onPick, wide) => {
    const sel = h('select', {});
    let had = '';
    sel.addEventListener('change', () => tilesSet({ [key]: sel.value, ...(onPick ? onPick(sel.value) : {}) }));
    tlSyncs.push(() => {
      const list = typeof opts === 'function' ? opts(look()) : opts;
      const want = list.map((o) => o[0]).join();
      if (want !== had) { had = want; sel.replaceChildren(...list.map(([v, t]) => h('option', { value: v }, t))); }
      sel.value = String(look()[key]);
      if (sel.selectedIndex < 0) sel.value = String(tileLookFor('grid')[key]);
    });
    return field(h('label', { class: wide ? 'wide' : null }, label, sel), when);
  };
  const tick = (key, label) => {
    const cb = h('input', { type: 'checkbox' });
    cb.addEventListener('change', () => tilesSet({ [key]: cb.checked }));
    tlSyncs.push(() => { cb.checked = look()[key]; });
    return h('label', { class: 'tl-tick' }, cb, label);
  };

  const presets = TILE_PRESETS.map((p) => {
    const full = { ...TILE_DEFAULTS, ...p.look };
    const b = h('button', { type: 'button', class: 'tp-card', onclick: () => { tileDraft = { ...full }; tilesPreview(); } }, presetSketch(p), p.name);
    tlSyncs.push(() => b.setAttribute('aria-pressed', String(sameLook(look(), full))));
    return b;
  });

  const px = (v) => `${v}px`;
  body.replaceChildren(
    h('div', { class: 'tp-sec' }, 'Start from'),
    h('div', { class: 'tp-presets' }, presets),

    h('div', { class: 'tp-sec' }, 'Arrangement'),
    h('div', { class: 'tp-fields' },
      seg('arrange', 'Icon', [['beside', 'Beside the text'], ['above', 'Above the text']]),
      seg('align', 'Line up', [['left', 'Left'], ['center', 'Centre']], (l) => l.arrange === 'above'),
      slider('width', 'Tile width', 80, 360, 10, (v) => (v ? `at least ${v}px` : 'Automatic')),
      choice('frame', 'Tile', [['card', 'Card'], ['outline', 'Outline only'], ['plain', 'No box']], null, null, true)),

    h('div', { class: 'tp-sec' }, 'Icon'),
    h('div', { class: 'tp-fields' },
      slider('iconSize', 'Size', 24, 128, 2, px),
      choice('iconBack', 'Behind the icon', [['rounded', 'Rounded square'], ['circle', 'Circle'], ['square', 'Square'], ['none', 'Nothing']], null, null, true)),

    h('div', { class: 'tp-sec' }, 'Text'),
    h('div', { class: 'tp-fields' },
      tick('name', 'Title'), tick('detail', 'Description line'),
      slider('nameSize', 'Title size', 11, 24, 1, px, (l) => l.name),
      choice('nameLines', 'Long titles', [['1', 'Cut off with …'], ['2', 'Up to 2 lines'], ['3', 'Up to 3 lines']], (l) => l.name, (v) => ({ nameLines: Number(v) }), true)),

    h('div', { class: 'tp-sec' }, 'Status'),
    h('div', { class: 'tp-fields' },
      choice('status', 'Where', (l) => [
        ...(l.arrange === 'beside' ? [['end', 'Right side']] : []),
        ['corner', 'Top corner'], ['icon', 'On the icon'], ...(l.name ? [['name', 'Before the title']] : []),
        ['above', 'New line, above the title'], ['below', 'New line, at the bottom'], ['edge', 'Coloured edge'], ['none', 'Don’t show']],
      null, (v) => ((v === 'above' || v === 'below') && look().statusText === 'none' ? { statusText: 'state' } : {})),
      choice('statusText', 'Shows', [['none', 'Dot'], ['state', 'Dot and state'], ['uptime', 'Dot and how long']], (l) => STATUS_WORDS.includes(tileLookFor('grid').status))),
    h('p', { class: 'hint' }, 'This applies with every colour theme, for everyone who opens the page. Groups set to List or Compact keep the icon beside the text. Spacing, corners and shadow are in the theme (Colours, then Customize…).'));
  tilesSync();
}

function tilesTab(on) {
  tl('tp-browse').hidden = on;
  tl('tl-pane').hidden = !on;
  document.querySelectorAll('#tp-tabs button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.t === 'tiles') === on)));
  if (on) { tilesBuild(); tilesSample(); }
}

// Closing the panel: false = the user wants to keep editing.
function tilesClose() {
  if (tilesDirty() && !confirm('Discard your unsaved tile changes?')) return false;
  const had = tilesDirty();
  tileDraft = null;
  if (had) render();
  return true;
}

function initTilesUI() {
  document.querySelectorAll('#tp-tabs button').forEach((b) => b.addEventListener('click', () => tilesTab(b.dataset.t === 'tiles')));
  tl('tl-discard').addEventListener('click', () => { tileDraft = null; tilesPreview(); });
  tl('tl-save').addEventListener('click', async () => {
    try {
      const r = await api('PUT', 'api/tiles', tileDraft);
      state.data.tiles = r.tiles;
      tileDraft = null;
      tilesPreview();
      toast('Tile look saved');
    } catch (e) { toast(`Couldn't save: ${e.message}`); }
  });
}
