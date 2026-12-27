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
  border: 'theme', borderStyle: 'solid', borderColor: 'theme', borderHex: '#e8590c',
  usage: false, net: false, ports: false, version: false,
  shade: 'none', shadeColor: 'accent', shadeHex: '#e8590c', shadeStrength: 14, shadow: 'theme',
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
  { id: 'tinted', name: 'Tinted', look: { iconSize: 48, iconBack: 'none', border: 'none', shade: 'flat', shadow: 'none' } },
  { id: 'signal', name: 'Status colours', look: { iconSize: 48, iconBack: 'none', status: 'below', statusText: 'state', detail: false, border: 'medium', borderColor: 'status', shade: 'fade', shadeColor: 'status' } },
  { id: 'raised', name: 'Raised', look: { arrange: 'above', iconSize: 64, iconBack: 'none', nameLines: 2, detail: false, status: 'corner', shade: 'fade', shadeColor: 'neutral', shadeStrength: 10, shadow: 'raised' } },
  { id: 'neon', name: 'Glow', look: { iconSize: 48, iconBack: 'none', status: 'below', statusText: 'state', detail: false, borderColor: 'accent', shadow: 'glow' } },
];

// What a tile says besides its look. A ready-made look leaves these as they are.
const TILE_EXTRAS = ['usage', 'net', 'ports', 'version'];
const extrasOf = (l) => Object.fromEntries(TILE_EXTRAS.map((k) => [k, l[k]]));

let tileDraft = null; // the look being tried out (unsaved), or null

const savedLook = () => ({ ...TILE_DEFAULTS, ...((state.data && state.data.tiles) || {}) });
const tileLook = () => tileDraft || savedLook();
const sameLook = (a, b) => Object.keys(TILE_DEFAULTS).every((k) => a[k] === b[k]);
function tilesDirty() { return !!tileDraft && !sameLook(tileDraft, savedLook()); }

// Status next to words needs room, which the dot-only places don't have.
const STATUS_WORDS = ['end', 'above', 'below'];

/*
 * The look for one group. Every layout follows every option. The one exception is Compact while the look is
 * still Classic: with nothing chosen to follow, it keeps its own small tiles (name only).
 */
const smallTiles = (layout, l = tileLook()) => layout === 'compact' && Object.keys(TILE_DEFAULTS).every((k) => TILE_EXTRAS.includes(k) || l[k] === TILE_DEFAULTS[k]);
function tileLookFor(layout) {
  const l = { ...tileLook() };
  if (smallTiles(layout, l)) { l.iconSize = 28; l.nameSize = 13.5; }
  if (l.arrange === 'above' && l.status === 'end') l.status = 'corner'; // there is no "end" of a stacked tile
  if (!l.name && l.status === 'name') l.status = 'icon';
  if (!STATUS_WORDS.includes(l.status)) l.statusText = 'none';
  return l;
}

const BORDER_PX = { none: 0, thin: 1, medium: 2, thick: 4 };

function dressGrid(ul) {
  const layout = ul.dataset.layout;
  const l = tileLookFor(layout);
  const above = l.arrange === 'above';
  const small = smallTiles(layout);
  ul.className = ['grid', `layout-${layout}`, `tiles-${l.arrange}`, above && l.align === 'left' && 'align-left', `frame-${l.frame}`,
    `ib-${l.iconBack}`, `st-${l.status}`, l.statusText !== 'none' && 'st-words', l.nameLines > 1 && 'name-wrap',
    // No box, nothing to draw on it; an outline has a border but no inside.
    l.frame !== 'plain' && l.borderColor !== 'theme' && `bc-${l.borderColor}`, l.frame === 'card' && l.shade !== 'none' && `shade-${l.shade} sc-${l.shadeColor}`,
    l.frame === 'card' && l.shadow !== 'theme' && `shadow-${l.shadow}`, !l.name && 'no-name', small && 'small-tiles'].filter(Boolean).join(' ');
  const usual = above ? Math.max(l.iconSize + 44, l.name ? Math.round(l.nameSize * 9) : 0, l.detail || l.ports || l.version ? 150 : 0, l.net ? 172 : l.usage ? 130 : 0) : 230 + Math.max(0, l.iconSize - 42) + Math.max(0, l.nameSize - 15) * 8 + (l.status === 'end' && l.statusText !== 'none' ? 80 : 0);
  // Compact tiles have less space around what's in them, so more fit across.
  const auto = small ? 175 : usual - (layout === 'compact' ? (above ? 14 : 30) : 0);
  // On a phone, three stacked tiles or two side-by-side ones should fit across.
  const phone = above ? Math.min(auto, Math.max(l.iconSize + 28, l.name ? Math.round(l.nameSize * 6.8) : 0, l.net || l.version ? 150 : 0)) : Math.max(160, l.iconSize + 118) + (l.status === 'end' && l.statusText !== 'none' ? 110 : 0);
  const set = (k, v) => ul.style.setProperty(k, v);
  const px = BORDER_PX[l.border];
  if (px === undefined || l.frame === 'plain') ul.style.removeProperty('--tb-w');
  else set('--tb-w', `${l.borderStyle === 'double' && px ? Math.max(3, px) : px}px`); // two lines need three pixels
  set('--tb-style', l.borderStyle);
  set('--tb-hex', l.borderHex);
  set('--shade-hex', l.shadeHex);
  set('--shade-p', `${l.shadeStrength}%`);
  set('--icon', `${l.iconSize}px`);
  set('--name', `${l.nameSize}px`);
  set('--name-lines', l.nameLines);
  set('--tile-w', `${l.width || auto}px`);
  set('--tile-w-phone', `${l.width || (small ? 175 : phone)}px`);
  if (l.width) set('--list-w', `${l.width}px`); else ul.style.removeProperty('--list-w');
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
  else { render(); tilesSample(); tilesNeedUsage(); }
  tilesSync();
}

// Trying out CPU or network before saving: the server isn't measuring yet, so ask once.
let usageAsked = false;
async function tilesNeedUsage() {
  const l = tileLook();
  if (!(l.usage || l.net) || usageAsked || !state.data || state.data.apps.some((a) => a.usage)) return;
  usageAsked = true;
  try {
    const by = new Map((await api('GET', 'api/docker/usage')).usage.map((u) => [u.id, u.mem === null ? null : u]));
    for (const a of state.data.apps) a.usage = by.get(a.id) || null;
    if (state.data.apps.some((a) => a.usage)) { render(); if (tileDraft) tilesSample(); }
  } catch { /* the tiles just stay without */ } finally { usageAsked = false; }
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
  const paint = [l.borderColor !== 'theme' && `bc-${l.borderColor}`, l.shade !== 'none' && `shade-${l.shade} sc-${l.shadeColor}`, l.shadow !== 'theme' && `shadow-${l.shadow}`].filter(Boolean).join(' ');
  const bw = BORDER_PX[l.border];
  return h('span', { style: `--shade-p:${l.shadeStrength + 6}%${bw === undefined ? '' : `;border-width:${bw}px`}`, class: `sk ${paint} ${above ? 'sk-above' : ''} ${l.align === 'left' ? 'sk-left' : ''} sk-${l.frame}`, 'aria-hidden': 'true' },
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
  const colour = (key, label, when) => {
    const inp = h('input', { type: 'color', 'aria-label': label });
    inp.addEventListener('input', () => tilesSet({ [key]: inp.value }, true));
    tlSyncs.push(() => { inp.value = look()[key]; });
    return field(h('label', {}, label, inp), when);
  };
  const tick = (key, label) => {
    const cb = h('input', { type: 'checkbox' });
    cb.addEventListener('change', () => tilesSet({ [key]: cb.checked }));
    tlSyncs.push(() => { cb.checked = look()[key]; });
    return h('label', { class: 'tl-tick' }, cb, label);
  };

  const presets = TILE_PRESETS.map((p) => {
    const full = { ...TILE_DEFAULTS, ...p.look };
    const b = h('button', { type: 'button', class: 'tp-card', onclick: () => { tileDraft = { ...full, ...extrasOf(look()) }; tilesPreview(); } }, presetSketch(p), p.name);
    tlSyncs.push(() => b.setAttribute('aria-pressed', String(sameLook(look(), { ...full, ...extrasOf(look()) }))));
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

    ...[h('div', { class: 'tp-sec' }, 'Border'),
      h('div', { class: 'tp-fields' },
        choice('border', 'Thickness', [['theme', 'Same as theme'], ['none', 'None'], ['thin', 'Thin'], ['medium', 'Medium'], ['thick', 'Thick']]),
        choice('borderStyle', 'Line', [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['double', 'Double']], (l) => l.border !== 'none'),
        choice('borderColor', 'Colour', [['theme', 'Same as theme'], ['accent', 'Accent'], ['status', 'By status'], ['strong', 'High contrast'], ['custom', 'Pick one…']], (l) => l.border !== 'none' || l.shadow === 'glow'),
        colour('borderHex', 'Border colour', (l) => l.borderColor === 'custom' && (l.border !== 'none' || l.shadow === 'glow')))].map((n) => field(n, (l) => l.frame !== 'plain')),

    ...[h('div', { class: 'tp-sec' }, 'Shading and shadow'),
      h('div', { class: 'tp-fields' },
        choice('shade', 'Shading', [['none', 'None'], ['flat', 'Even'], ['fade', 'Fading out']]),
        choice('shadeColor', 'Shade colour', [['accent', 'Accent'], ['status', 'By status'], ['neutral', 'Grey'], ['custom', 'Pick one…']], (l) => l.shade !== 'none'),
        colour('shadeHex', 'Your colour', (l) => l.shade !== 'none' && l.shadeColor === 'custom'),
        slider('shadeStrength', 'Strength', 4, 40, 1, (v) => `${v}%`, (l) => l.shade !== 'none'),
        choice('shadow', 'Shadow', [['theme', 'Same as theme'], ['none', 'None'], ['soft', 'Soft'], ['strong', 'Strong'], ['raised', 'Raised'], ['glow', 'Glow, in the border colour']], null, null, true))].map((n) => field(n, (l) => l.frame === 'card')),

    h('div', { class: 'tp-sec' }, 'Icon'),
    h('div', { class: 'tp-fields' },
      slider('iconSize', 'Size', 24, 128, 2, px),
      choice('iconBack', 'Behind the icon', [['rounded', 'Rounded square'], ['circle', 'Circle'], ['square', 'Square'], ['none', 'Nothing']], null, null, true)),

    h('div', { class: 'tp-sec' }, 'Text'),
    h('div', { class: 'tp-fields' },
      tick('name', 'Title'), tick('detail', 'Description line'),
      slider('nameSize', 'Title size', 11, 24, 1, px, (l) => l.name),
      choice('nameLines', 'Long titles', [['1', 'Cut off with …'], ['2', 'Up to 2 lines'], ['3', 'Up to 3 lines']], (l) => l.name, (v) => ({ nameLines: Number(v) }), true)),

    h('div', { class: 'tp-sec' }, 'Also show'),
    h('div', { class: 'tp-fields' }, tick('usage', 'CPU and memory'), tick('net', 'Network speed'), tick('ports', 'Ports'), tick('version', 'Version')),
    h('p', { class: 'hint' }, 'In small print under the title, on your home network only. Version is the image’s age when it doesn’t say.'),

    h('div', { class: 'tp-sec' }, 'Status'),
    h('div', { class: 'tp-fields' },
      choice('status', 'Where', (l) => [
        ...(l.arrange === 'beside' ? [['end', 'Right side']] : []),
        ['corner', 'Top corner'], ['icon', 'On the icon'], ...(l.name ? [['name', 'Before the title']] : []),
        ['above', 'New line, above the title'], ['below', 'New line, at the bottom'], ['edge', 'Coloured edge'], ['none', 'Don’t show']],
      null, (v) => ((v === 'above' || v === 'below') && look().statusText === 'none' ? { statusText: 'state' } : {})),
      choice('statusText', 'Shows', [['none', 'Dot'], ['state', 'Dot and state'], ['uptime', 'Dot and how long']], (l) => STATUS_WORDS.includes(tileLookFor('grid').status))),
    h('p', { class: 'hint' }, 'This applies with every colour theme, for everyone who opens the page. Spacing and corners are in the theme (Colours, then Customize…).'));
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
