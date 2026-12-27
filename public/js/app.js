'use strict';

const $ = (s, root = document) => root.querySelector(s);
const state = { data: null, edit: false, visitors: false, settings: false, proxies: false, query: '', editing: null, page: '' };
try { state.page = localStorage.getItem('uh-page') || ''; } catch { /* storage unavailable */ }
// Internet view, signed in: which links the tiles open. Remembered per browser once chosen; until then the
// server's guess (are you at home?) decides.
const POLL_MS = 15000;
const VIEWS = ['proxies', 'settings', 'visitors'];
const VIEW_LABEL = { proxies: 'Proxies', settings: 'Settings', visitors: 'Visitors' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function hash(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h);
}

// Replace [HOST] with HOST_IP, or the hostname you reached this page by.
function resolveHost(url) {
  if (!url) return '';
  let h = (state.data && state.data.hostIp) || location.hostname;
  if (h.includes(':') && !h.startsWith('[')) h = `[${h}]`; // IPv6
  return url.replace(/\[HOST\]/gi, h);
}

const safeHref = (u) => (/^https?:\/\//i.test(u) ? u : '');
// Tile icons may also be images uploaded to this app (icons/<hash>.png ...).
const safeIconUrl = (u) => safeHref(u) || (/^icons\/[a-f0-9]{16}\.(png|jpe?g|webp|gif)$/.test(u) ? u : '');

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch(url, opts);
  } catch {
    // No answer at all (the browser's own wording, such as Firefox's "NetworkError when attempting to fetch
    // resource", says nothing useful): the server was restarting, the connection dropped for a moment, or a
    // browser extension (a blocker) stopped the request; the browser can't tell these apart.
    const e = new Error("Couldn't reach the homepage just now. It may have been restarting, the connection may have dropped, or a browser extension may have blocked the request.");
    e.network = true;
    throw e;
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.login) { location.href = 'login'; throw new Error('Login required'); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

/* ---------------------------------------------------------------- Loading */

let lastSig = '';
let loadFailed = false; // the last refresh got no answer: the next one that does redraws (and clears the banner)
async function load(quiet) {
  try {
    const d = await api('GET', 'api/home');
    // Everything except the live server stats decides whether the page needs redrawing.
    const sig = JSON.stringify({ ...d, stats: null });
    const same = sig === lastSig && !loadFailed;
    lastSig = sig;
    loadFailed = false;
    state.data = d;
    // Back after a dropped connection: panels that gave up on a request try again.
    if (typeof secviewRecover === 'function') secviewRecover();
    if (quiet && same) { renderStats(d); return; } // nothing changed: leave the page (and your scroll position) alone
    const y = window.scrollY;
    render();
    if (y) window.scrollTo(0, y);
    resumePwChange(d);
  } catch (e) {
    loadFailed = true;
    showBanner(e.network ? `${e.message} Trying again every ${POLL_MS / 1000} seconds.` : `Could not load the homepage: ${e.message}`);
  }
}

function showBanner(msg) {
  const b = $('#banner');
  b.textContent = msg || '';
  b.hidden = !msg;
}

/* -------------------------------------------------------------- Rendering */

/*
 * Which addresses the tiles open: 'internet', 'home' or 'tailnet'. A choice made at the top is remembered per
 * situation (at home, on the tailnet, over the internet), so choosing Home network at home doesn't stop the page
 * from starting on Tailnet when you are away.
 */
const onServer = () => location.hostname; // the name this page was opened by
const viaTailnetName = () => /\.ts\.net$/i.test(onServer()) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(onServer());
const onTailnet = (d) => !!d.tailnet && (d.tailnet.here || viaTailnetName());
const linkPlace = (d) => (onTailnet(d) ? 'uh-linkmode-tailnet' : d.remote ? 'uh-linkmode' : 'uh-linkmode-home');
function linkChoice(d) { try { return localStorage.getItem(linkPlace(d)) || ''; } catch { return (state.linkChoices || {})[linkPlace(d)] || ''; } }

// The tiles for one kind of link: only the apps that have such an address, each opening it.
function itemsBy(d, mode) {
  const items = [
    ...d.apps.map((a) => ({ ...a, kind: 'app' })),
    ...d.links.map((l) => ({ ...l, kind: 'link', state: 'link' })),
  ];
  if (mode === 'tailnet') {
    // Opened on the server's own tailnet address, Unraid's page is on that address too.
    const at = (i) => i.tailnetUrl || (i.builtin && !d.remote && viaTailnetName() ? i.url.replace(/\[HOST\]/gi, onServer()) : '');
    return items.map((i) => ({ ...i, url: at(i), showHost: true, remoteStatus: null })).filter((i) => i.url);
  }
  if (!d.remote) return mode === 'home' ? items : items.filter((i) => i.internet && i.remoteUrl).map((i) => ({ ...i, url: i.remoteUrl, showHost: true }));
  // Over the internet the server sends each tile's internet address, and (signed in) its home address.
  if (mode === 'home') return items.filter((i) => i.lanUrl).map((i) => ({ ...i, url: i.lanUrl }));
  return items.filter((i) => i.internet !== false && i.url);
}

// What there is to choose from, always in the same order, leaving out what no app has.
function linkModes(d) {
  const some = (mode, test) => itemsBy(d, mode).some((i) => !i.hidden && test(i));
  const m = [];
  if (!d.remote || (d.remoteLinks && d.remoteLinks.lan)) m.push('home');
  if (d.tailnet && some('tailnet', (i) => i.tailnetUrl)) m.push('tailnet');
  if ((d.remote || d.homeInternetLinks) && some('internet', () => true)) m.push('internet');
  return m.length ? m : ['internet'];
}

function linkMode(d) {
  if (state.edit) return d.remote ? 'internet' : 'home'; // editing needs every tile
  const can = linkModes(d), chosen = linkChoice(d);
  if (can.includes(chosen)) return chosen;
  if (can.includes('tailnet') && onTailnet(d)) return 'tailnet';
  const start = d.remote && !(d.remoteLinks && d.remoteLinks.lan && d.remoteLinks.home) ? 'internet' : 'home';
  return can.includes(start) ? start : can[0];
}

const allItems = () => itemsBy(state.data, state.edit ? (state.data.remote ? 'internet' : 'home') : linkMode(state.data));

// The "Open apps by" row, with how many apps each choice has and where the chosen links work.
function renderLinks(d, off) {
  const modes = linkModes(d), now = linkMode(d);
  $('#links').hidden = off || modes.length < 2;
  if ($('#links').hidden) return;
  const count = (m) => itemsBy(d, m).filter((i) => !i.hidden).length;
  for (const b of document.querySelectorAll('#link-mode button')) {
    const m = b.dataset.lm;
    b.hidden = !modes.includes(m);
    if (b.hidden) continue;
    b.setAttribute('aria-pressed', String(m === now));
    b.querySelector('b').textContent = count(m);
  }
  const guessed = d.remote && now === 'home' && !linkChoice(d);
  $('#links-note').textContent = {
    home: d.remote || onTailnet(d) ? `${guessed ? 'You seem to be at home. ' : ''}These links only work on your home network.` : 'These links work on your home network.',
    tailnet: 'These links work on any device connected to your tailnet.',
    internet: 'These links work anywhere.',
  }[now] + (count(now) < Math.max(...modes.map(count)) ? ` Apps without ${now === 'home' ? 'a home-network' : now === 'tailnet' ? 'a tailnet' : 'an internet'} address are left out.` : '');
}

// Apps are on the tailnet, but its name is still missing.
function tailnetHints(d, main) {
  if (!d.tailnet || !d.tailnet.needsName || d.readOnly || !(state.edit || onTailnet(d))) return;
  const n = d.tailnet.needsName;
  const p = el('p', 'hint link-hint', `${n} app${n === 1 ? ' is' : 's are'} on your tailnet. To link to ${n === 1 ? 'it' : 'them'}, `);
  // Opened by a tailnet name, the page can read it off; saving it is still your click.
  const seen = /\.([a-z0-9-]+\.ts\.net)$/i.exec(onServer());
  if (seen) {
    const b = el('button', 'btn small', `use ${seen[1]}`); b.type = 'button';
    b.addEventListener('click', () => act(() => api('PUT', 'api/options', { options: { TAILNET_NAME: seen[1] } })));
    p.append(b);
  } else p.append('enter its name under Settings → Reaching apps from the internet → Tailnet name.');
  main.append(p);
}

function render() {
  const d = state.data;
  if (!d) return;
  hideTip();
  document.title = d.title;
  themeSync(d);
  clockSync(d.clock);
  bmHeader(d);
  $('#title').textContent = d.title;
  $('#title').hidden = state.edit;
  const ti = $('#title-input');
  ti.hidden = !state.edit;
  if (document.activeElement !== ti) ti.value = d.title;
  const view = VIEWS.find((v) => state[v]);
  $('#edit-toggle').hidden = d.readOnly || !!view;
  // Locked and not signed in: say so, and offer the one thing that lifts it.
  const lock = $('#locked-note');
  lock.hidden = !d.locked;
  if (d.locked && !lock.dataset.built) {
    lock.dataset.built = '1';
    lock.append('Locked — ');
    const a = el('a', 'app-pw-link', 'sign in'); a.href = 'login';
    lock.append(a, ' to make changes.');
  }
  // One button per page that takes over from the tiles; the open page's button reads "Apps" to go back.
  $('#visitors-toggle').hidden = d.remote || !(d.analytics && d.analytics.enabled);
  $('#settings-toggle').hidden = d.remote || d.readOnly;
  $('#proxies-toggle').hidden = d.remote || d.readOnly || !(d.npm && d.npm.configured);
  for (const v of VIEWS) $(`#${v}-toggle`).setAttribute('aria-pressed', String(!!state[v]));
  renderLinks(d, state.edit || !!view);
  $('#add-link').hidden = d.readOnly || !state.edit;
  $('#logout').hidden = !(d.auth && d.auth.enabled);
  $('#change-pw').hidden = !(d.auth && d.auth.canChangePassword && state.edit);
  document.body.classList.toggle('editing', state.edit);

  showBanner([
    d.error && `Docker scan failed: ${d.error}. Showing the last known list.`,
    d.settingsError && `settings.json can't be read (${d.settingsError}). Changes won't be saved until it's fixed.`,
  ].filter(Boolean).join(' '));

  const q = state.query.trim().toLowerCase();
  const items = allItems()
    .filter((i) => state.edit || !i.hidden)
    .filter((i) => !q || [i.name, i.image, i.group, i.description, i.id]
      .some((v) => v && String(v).toLowerCase().includes(q)));

  // Groups in the saved order (server sends it), each with its tiles A–Z.
  const byGroup = new Map((d.groups || []).map((g) => [g, []]));
  for (const i of items) {
    if (!byGroup.has(i.group)) byGroup.set(i.group, []);
    byGroup.get(i.group).push(i);
  }
  const order = [...byGroup.keys()];

  // Pages (tabs): each group lives on one page; searching looks across all of them.
  const pages = d.pages || [];
  const tabsOn = pages.length > 1;
  const pageOf = (g) => (d.groupPages && d.groupPages[g] && pages.includes(d.groupPages[g]) ? d.groupPages[g] : pages[0]);
  state.pageOf = tabsOn ? pageOf : () => '';
  if (tabsOn && !pages.includes(state.page)) state.page = pages[0];
  renderTabs(pages, tabsOn && !q, order, byGroup, pageOf);
  const onPage = (g) => !tabsOn || !!q || pageOf(g) === state.page;

  const main = $('#groups');
  main.replaceChildren();
  main.className = `page-${d.pageLayout || 'stacked'}`;
  const pl = $('#page-layout');
  pl.hidden = d.readOnly || !state.edit;
  pl.value = d.pageLayout || 'stacked';
  // Proxy hosts: their own page, so it is obvious where to see and change what can be reached from the
  // internet. Home network only, and only for someone who can make changes.
  if (state.proxies && !d.remote && !d.readOnly && d.npm) {
    pl.hidden = true;
    renderTabs(pages, false, order, byGroup, pageOf);
    main.className = 'page-stacked';
    const back = el('div', 'sec-btns');
    const b = el('button', 'btn', '← Back to apps'); b.type = 'button';
    b.addEventListener('click', () => showView(null));
    back.append(b);
    main.append(back, proxiesPage(d));
    renderStats(d);
    return;
  }

  // The Settings page takes over the page in the same way the Visitors dashboard does. Home network only.
  if (state.settings && !d.remote && !d.readOnly) {
    pl.hidden = true;
    renderTabs(pages, false, order, byGroup, pageOf);
    main.className = 'page-stacked';
    const back = el('div', 'sec-btns');
    const b = el('button', 'btn', '← Back to apps'); b.type = 'button';
    b.addEventListener('click', () => toggleSettings(false));
    back.append(b);
    main.append(back, settingsBox(d));
    renderStats(d);
    return;
  }

  // The Visitors dashboard is also reachable without entering Edit mode (home network only). It takes
  // over the page, so the tiles, tabs and layout picker step aside while it is open.
  if (state.visitors && !d.remote && d.analytics && d.analytics.enabled) {
    pl.hidden = true;
    renderTabs(pages, false, order, byGroup, pageOf);
    main.className = 'page-stacked';
    const back = el('div', 'sec-btns');
    const b = el('button', 'btn', '← Back to apps'); b.type = 'button';
    b.addEventListener('click', () => toggleVisitors(false));
    back.append(b);
    main.append(back, connectionsBox(d), securityOverviewBox(d), visitorsBox(d));
    renderStats(d);
    return;
  }

  tailnetHints(d, main);
  const free = d.pageLayout === 'free';
  const host = free ? el('div', 'canvas') : main;
  let shown = 0;
  // Pinned favourites sit above everything, on every page.
  const pinned = items.filter((i) => i.pinned && !i.hidden).sort((x, y) => x.name.localeCompare(y.name));
  if (pinned.length && !state.edit && !q) main.append(pinnedSection(pinned));
  order.forEach((g, idx) => {
    if (!onPage(g)) return;
    const list = byGroup.get(g).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length && (!state.edit || q)) return; // empty groups only show while editing
    host.append(groupSection(g, list, idx, order));
    shown += list.length;
  });
  if (free) { main.append(host); layoutFree(host); } else if (state.ro) { state.ro.disconnect(); state.ro = null; }
  if (!shown && !state.edit) {
    main.append(el('p', 'empty', q ? `No apps match “${state.query}”.`
      : d.remote ? (linkMode(d) === 'home' ? 'No home-network addresses are known yet.' : 'Nothing is shared for remote access yet. On your home network, edit an app and fill in its Remote URL.')
        : tabsOn && items.length ? `Nothing on this page yet.${d.readOnly ? '' : ' Press Edit to add a group here, then + Add apps to fill it.'}` : 'No apps found yet.'));
  }
  renderStats(d);
  tilesNeedUsage(); // first look after opening the page
  if (state.edit && !q) { main.append(newGroupForm()); main.append(pagesBox(d)); main.append(remoteBox(d)); main.append(npmPointer(d)); main.append(cfBox(d)); main.append(monitorBox(d)); main.append(visitorsBox(d)); main.append(securityBox(d)); main.append(backupBox(d)); }

  // Remembered containers that are no longer on the server
  if (state.edit && d.missing && d.missing.length) {
    const section = el('section', 'group missing');
    section.append(el('h2', null, 'Remembered, not on this server'));
    section.append(el('p', 'hint', 'Settings for removed containers are kept so they come back as you left them if you reinstall. Forget any you no longer need.'));
    const grid = el('ul', 'grid');
    for (const mi of d.missing.slice().sort((a, b) => a.name.localeCompare(b.name))) {
      const li = el('li');
      const card = el('div', 'tile no-url is-missing');
      card.append(iconEl(mi));
      const text = el('div', 'text');
      text.append(el('span', 'name', mi.name), el('span', 'sub', shortImage(mi.image) || mi.id));
      card.append(text);
      const btn = el('button', 'tile-action', 'Forget');
      btn.type = 'button';
      btn.title = `Delete saved settings for ${mi.id}`;
      btn.addEventListener('click', () => forget(mi));
      li.append(card, btn);
      grid.append(li);
    }
    section.append(grid);
    main.append(section);
  }

  // Group suggestions for the editor
  const dl = $('#group-list');
  dl.replaceChildren(...order.map((g) => {
    const o = document.createElement('option'); o.value = g; if (tabsOn) o.label = `on ${pageOf(g)}`; return o;
  }));

  const running = d.apps.filter((a) => a.state === 'running').length;
  const when = d.scannedAt ? new Date(d.scannedAt).toLocaleTimeString() : '—';
  const nShown = d.remote ? allItems().length : 0;
  const foot = $('#footer');
  foot.replaceChildren(d.remote ? `${nShown} ${linkMode(d) === 'home' ? 'home-network' : linkMode(d) === 'tailnet' ? 'tailnet' : 'shared'} link${nShown === 1 ? '' : 's'} · remote view`
    : `${running} of ${d.apps.length} containers running · last scan ${when}`);
  // Home network: which version this is, and the bookmarks extension.
  if (!d.remote && d.version) {
    const v = el('a', null, `Unraid Home ${d.version}`);
    v.href = 'https://github.com/rcodehub/unraid-home/blob/main/CHANGELOG.md';
    v.target = '_blank'; v.rel = 'noopener noreferrer'; v.title = 'What changed in each version';
    foot.append(' · ', v);
  }
  if (!d.remote && d.extension) {
    // The extension for this browser: Firefox gets the .xpi (which it offers to install), others the .zip.
    const firefox = /firefox|librewolf|waterfox/i.test(navigator.userAgent);
    // An install that synced lately with an older version: say so here, where it's seen.
    const old = d.extensionUpdates || [];
    const x = el('a', old.length ? 'ext-update' : null, old.length ? `Bookmarks extension ${d.extensionVersion}: update available` : 'Bookmarks extension');
    x.href = `downloads/unraid-home-bookmarks.${firefox ? 'xpi' : 'zip'}`;
    if (!firefox) x.download = '';
    x.title = old.length
      ? `${old.map((e) => `${e.browser === 'firefox' ? 'Firefox' : 'Chrome / Edge'} on ${e.ip} has ${e.version}`).join('; ')}. This homepage has ${d.extensionVersion}. The Bookmarks window says how to update.`
      : `The browser extension that keeps a bookmarks folder of your apps up to date (${firefox ? 'Firefox' : 'Chrome, Edge, Brave'}). The Bookmarks window has both versions and says how to install them.`;
    foot.append(' · ', x);
  }
}

/* ---------------------------------------------------------------- Groups */

const DRAG_TYPE = 'application/x-unraid-home-tile';
const LAYOUTS = [['grid', 'Grid'], ['list', 'List ↕'], ['row', 'Row ↔'], ['compact', 'Compact']];
const LAYOUT_HELP = 'Grid: tiles wrap across the width · List ↕: one per line, vertical · Row ↔: one horizontal, scrolling line · Compact: less space around each tile';
const layoutOf = (g) => (state.data.layouts && state.data.layouts[g]) || 'grid';

function groupSection(g, list, idx, order) {
  const section = el('section', 'group');
  section.dataset.group = g;

  if (state.edit) {
    const head = el('div', 'group-head');
    const name = el('input', 'group-name');
    name.value = g;
    name.maxLength = 60;
    name.setAttribute('aria-label', `Group name: ${g}`);
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') name.blur();
      else if (e.key === 'Escape') { name.value = g; name.blur(); }
    });
    name.addEventListener('change', () => renameGroup(g, name.value.trim(), order, name));

    const count = el('span', 'group-count', `${list.length}`);
    count.title = `${list.length} item${list.length === 1 ? '' : 's'}`;

    const layout = el('select', 'layout-select');
    layout.title = `Layout for “${g}”\n${LAYOUT_HELP}`;
    layout.setAttribute('aria-label', `Layout for group ${g}`);
    for (const [value, label] of LAYOUTS) {
      const o = el('option', null, label);
      o.value = value;
      layout.append(o);
    }
    layout.value = layoutOf(g);
    layout.addEventListener('change', () => act(() => api('PUT', 'api/groups/layout', { name: g, layout: layout.value })));

    const up = iconButton('↑', `Move “${g}” up`, neighborIdx(order, idx, -1) < 0, () => moveGroup(order, idx, -1));
    const down = iconButton('↓', `Move “${g}” down`, neighborIdx(order, idx, 1) < 0, () => moveGroup(order, idx, 1));
    const moveTo = g === 'Apps' ? order.find((x) => x !== g) : 'Apps';
    const del = iconButton('✕', `Delete group “${g}”`, list.length > 0 && !moveTo, () => deleteGroup(g, list.length, moveTo));
    del.classList.add('danger');
    up.classList.add('move-btn'); down.classList.add('move-btn');
    const grip = el('span', 'icon-btn grip', '⠿');
    grip.title = state.data.pageLayout === 'free' ? `Drag to place “${g}” anywhere` : `Drag to reorder “${g}”`;
    grip.setAttribute('aria-hidden', 'true');
    const pageSel = pageSelect(g);
    const more = el('button', 'btn small add-apps', '+ Add apps'); more.type = 'button';
    more.title = `Move apps into “${g}” from any group or page`;
    more.addEventListener('click', () => addAppsOpen(g));
    head.append(grip, name, count, el('span', 'spacer'), more, ...(pageSel ? [pageSel] : []), layout, up, down, del);
    if (state.data.pageLayout === 'free') freeDrag(grip, section, 'move');
    else orderDrag(grip, section, g, order);
    section.append(head);
  } else {
    section.append(el('h2', null, g));
  }

  const layout = layoutOf(g);
  const grid = tileGrid(layout);
  for (const i of list) {
    const li = el('li');
    li.append(tile(i, layout));
    if (state.edit && i.kind === 'app') li.append(visibilityButton(i));
    if (state.edit && !i.builtin && i.id) li.append(pinButton(i));
    if (state.edit) makeDraggable(li, i);
    const href = safeHref(resolveHost(i.url || ''));
    if (!state.edit && href) { li.classList.add('has-copy'); li.append(copyButton(i, href)); }
    if (!state.edit && state.data.dockerControls && i.kind === 'app' && !i.self) li.append(controlButton(i));
    if (!state.edit) attachTip(li, i);
    grid.append(li);
  }
  if (state.edit && !list.length) grid.append(el('li', 'drop-hint', 'Drag apps here, or use + Add apps'));
  section.append(grid);
  if (state.edit) makeDropTarget(section, g);
  if (state.edit && state.data.pageLayout === 'free') {
    const rh = el('div', 'resize-handle');
    rh.title = 'Drag to change width';
    section.append(rh);
    freeDrag(rh, section, 'resize');
  }
  return section;
}

function iconButton(text, label, disabled, onClick) {
  const b = el('button', 'icon-btn', text);
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

function remoteBox(d) {
  const box = el('form', 'remote-box');
  const label = el('label', null, 'Remote domain');
  const input = el('input');
  input.type = 'text';
  input.maxLength = 253;
  input.placeholder = d.remoteDomainDefault || 'example.com';
  input.value = d.remoteDomain || '';
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');
  label.append(input);
  const domain = d.remoteDomain || d.remoteDomainDefault;
  const hint = el('p', 'hint', domain
    ? `Every app with a web UI gets https://<container-name>.${domain} as its Remote URL unless you give it its own (or type - in its Remote URL box to keep it off the remote view). Tiles only appear over the internet once they have a Remote URL.`
    : 'Optional. Enter your main domain (e.g. example.com) and every app with a web UI gets https://<container-name>.example.com as its Remote URL automatically. You can still override or exclude any tile.');
  box.append(label, hint);
  const save = () => {
    if (input.value.trim() === (d.remoteDomain || '')) return;
    act(() => api('PUT', 'api/settings', { remoteDomain: input.value.trim() }));
  };
  input.addEventListener('change', save);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  box.addEventListener('submit', (e) => e.preventDefault());
  return box;
}

/*
 * Nginx Proxy Manager: every app that could have a proxy host and what NPM has for it. Create what is
 * missing, remove what should not be reachable, and mark apps "no proxy" so they are never created.
 */
const npmState = { plan: null, results: null, kind: '', busy: false, error: '', picked: new Set(), seen: null, confirm: null, filter: '', checkedAt: null, renaming: null };

// One line saying what the last check found, for the toast and under the buttons.
function npmSummary(rows) {
  const c = {};
  for (const r of rows) { const k = npmKind(r); c[k] = (c[k] || 0) + 1; }
  const linked = rows.filter((r) => r.status === 'linked').length;
  const apps = rows.length - linked - rows.filter((r) => r.status === 'orphan').length;
  const parts = [`${apps} app${apps === 1 ? '' : 's'}`];
  if (c.missing) parts.push(`${c.missing} missing`);
  if (c.inplace) parts.push(`${c.inplace} in place`);
  if (c.elsewhere) parts.push(`${c.elsewhere} pointing elsewhere`);
  if (linked) parts.push(`${linked} other address${linked === 1 ? '' : 'es'} for an app`);
  parts.push(c.attention ? `${c.attention} need${c.attention === 1 ? 's' : ''} attention` : 'nothing needs attention');
  return parts.join(', ');
}

/*
 * Which missing hosts are ticked. The first list starts with every app that is on the homepage and not set to "no
 * proxy"; this homepage itself is only ever ticked by hand. After that the ticks are yours: each action brings a
 * fresh list, and only an app that wasn't on it before gets a tick, unless you had cleared them all.
 */
const npmTickable = (rows) => rows.filter((x) => x.status === 'new' && !x.hidden && !x.off && !x.self).map((x) => x.id);
function npmTicks(rows) {
  const can = new Set(rows.filter((x) => x.status === 'new' && !x.off).map((x) => x.id));
  const { seen, picked } = npmState;
  const cleared = seen && !picked.size && npmState.cleared;
  npmState.picked = new Set([...[...picked].filter((id) => can.has(id)), ...(cleared ? [] : npmTickable(rows).filter((id) => !seen || !seen.has(id)))]);
  npmState.seen = new Set([...(seen || []), ...rows.map((x) => x.id)]);
}

// kind: plan (check) | sync (create) | remove | proxy. A check started by the page itself (opening it, or
// after changing a setting) passes quiet, so only a check you asked for pops up a message.
async function npmCall(kind, body, quiet) {
  npmState.busy = true; npmState.error = ''; render();
  // Every action re-reads Nginx Proxy Manager, so refresh the connection line (host count) with it.
  connLoad(true);
  try {
    const r = await api('POST', `api/npm/${kind}`, body || {});
    npmState.checkedAt = new Date();
    npmState.plan = { rows: r.rows, counts: r.counts, forwardHost: r.forwardHost || (npmState.plan && npmState.plan.forwardHost) };
    npmState.results = r.results || null;
    npmState.kind = kind;
    npmState.confirm = null;
    npmTicks(r.rows);
    if (r.results && (kind === 'sync' || kind === 'remove')) {
      const ok = r.results.filter((x) => x.ok).length, bad = r.results.length - ok;
      const verb = kind === 'sync' ? 'Created' : 'Removed';
      toast(bad ? `${verb} ${ok}, ${bad} failed` : `${verb} ${ok} proxy host${ok === 1 ? '' : 's'}${kind === 'remove' && ok ? ' · set to never auto-create' : ''}`);
    }
    if (kind === 'proxy' && body.allow !== undefined) toast(body.allow ? 'Proxy host allowed again' : 'Set to no proxy: it will not be created');
    if (kind === 'proxy' && body.auto !== undefined) toast(body.auto ? `${body.id}: automatic creation allowed` : `${body.id}: never created automatically`);
    if (kind === 'plan' && !quiet) toast(`Checked Nginx Proxy Manager: ${npmSummary(r.rows)}`);
  } catch (e) {
    npmState.error = e.message;
    if (!quiet) toast(e.message);
  } finally {
    npmState.busy = false; render();
  }
}

/*
 * Renaming an app's address on the Proxies page: nginxproxymanager.example.com -> npm.example.com.
 * npmState.renaming = { id, value, host, error } while the box is open. Typing only updates the preview, so
 * the box never loses focus; the page is redrawn when the box opens, closes or saves.
 */
function npmAffix(r) {
  const cur = r.proxyName || r.defaultName;
  const at = r.domain.indexOf(cur);
  return at < 0 ? { pre: '', post: '' } : { pre: r.domain.slice(0, at), post: r.domain.slice(at + cur.length) };
}
function npmRenameOpen(r) {
  npmState.renaming = { id: r.id, value: r.proxyName || r.defaultName, host: r.status === 'exists', error: '' };
  npmState.confirm = null;
  render();
  const i = $('#px-rename-input');
  if (i) { i.focus(); i.select(); }
}
function npmRenameClose() { npmState.renaming = null; render(); }
async function npmRenameSave(r, value) {
  const rn = npmState.renaming;
  const name = String(value).trim().toLowerCase();
  npmState.busy = true; rn.error = ''; render();
  try {
    const out = await api('POST', 'api/npm/rename', { id: r.id, name, host: r.status === 'exists' && rn.host });
    npmState.renaming = null;
    if (out.rows) {
      npmState.plan = { rows: out.rows, counts: out.counts, forwardHost: out.forwardHost || (npmState.plan && npmState.plan.forwardHost) };
      npmState.checkedAt = new Date();
      npmState.results = null;
    }
    if (out.from === out.to) toast('Name unchanged');
    else if (out.renamedHost) toast(`${out.to} now reaches ${r.name}; ${out.from} no longer does${out.certificate ? '. Its SSL certificate is still for the old name: request a new one in Nginx Proxy Manager' : ''}`);
    else toast(`${r.name} is now ${out.to}${r.status === 'exists' ? `. The host for ${out.from} is still in Nginx Proxy Manager` : ''}`);
    load(true); // tiles, bookmarks and the remote view use the new address
  } catch (e) {
    if (npmState.renaming) npmState.renaming.error = e.message; else toast(e.message);
  } finally {
    npmState.busy = false; render();
  }
}
function npmRenameBox(r, n) {
  const rn = npmState.renaming;
  const { pre, post } = npmAffix(r);
  const box = el('div', 'px-rename');
  const lab = el('label', 'px-rename-label', 'Name in the address'); lab.htmlFor = 'px-rename-input';
  const line = el('div', 'px-rename-line');
  const input = el('input'); input.id = 'px-rename-input'; input.type = 'text'; input.value = rn.value;
  input.maxLength = 63; input.spellcheck = false; input.autocomplete = 'off'; input.autocapitalize = 'none';
  input.placeholder = r.defaultName;
  if (pre) line.append(el('span', 'px-rename-affix', pre));
  line.append(input);
  if (post) line.append(el('span', 'px-rename-affix', post));
  const preview = el('div', 'npm-note info');
  const showPreview = () => {
    const v = input.value.trim().toLowerCase() || r.defaultName;
    preview.textContent = v === (r.proxyName || r.defaultName) ? `Now: ${r.domain}` : `New address: ${pre}${v}${post} (was ${r.domain})`;
  };
  input.addEventListener('input', () => { rn.value = input.value; showPreview(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); npmRenameSave(r, input.value); }
    if (e.key === 'Escape') { e.preventDefault(); npmRenameClose(); }
  });
  showPreview();
  box.append(lab, line, preview);
  // What happens to the proxy host that already answers for the old address.
  if (r.status === 'exists') {
    const l = el('label', 'px-autotoggle px-rename-host');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = rn.host;
    const say = el('div', 'npm-note info');
    const explain = () => {
      say.textContent = cb.checked
        ? `The proxy host is renamed in Nginx Proxy Manager, so the new address works straight away and the old one stops. Nothing else about the host changes.${r.certificate ? ' It has an SSL certificate, which is for the old name: request a new one for the new name in Nginx Proxy Manager afterwards.' : ''}`
        : `The host for ${r.domain} stays as it is (it will be listed as having no container, ready to remove), and the new address shows as missing until you create it.`;
      say.className = `npm-note ${cb.checked && r.certificate ? 'bad' : 'info'}`;
    };
    cb.addEventListener('change', () => { rn.host = cb.checked; explain(); });
    explain();
    l.append(cb, 'Rename its proxy host in Nginx Proxy Manager too');
    box.append(l, say);
  } else if (r.status === 'differs') {
    box.append(el('div', 'npm-note info', `The host for ${r.domain} sends it somewhere else, so it is left alone.`));
  } else if (r.status === 'new') {
    box.append(el('div', 'npm-note info', 'There is no proxy host yet; Create makes it with the new name.'));
  } else if (r.status === 'duplicate') {
    box.append(el('div', 'npm-note info', 'Another app wants this same address. Giving this one its own name sorts that out.'));
  }
  box.append(el('div', 'npm-note info', `Tiles, bookmarks and the internet view use the new address. If Cloudflare has a route for each name rather than one for *.${post.replace(/^\./, '') || 'your domain'}, add one for the new name.`));
  if (rn.error) box.append(el('div', 'npm-note bad', rn.error));
  const btns = el('div', 'npm-bar');
  btns.append(npmButton('Save', 'primary', () => npmRenameSave(r, input.value)));
  if (r.proxyName) {
    const back = npmButton(`Use ${r.defaultName}`, '', () => npmRenameSave(r, ''));
    back.title = 'Go back to the container\'s own name';
    btns.append(back);
  }
  btns.append(npmButton('Cancel', '', npmRenameClose));
  box.append(btns);
  return box;
}

function npmButton(text, cls, onClick) {
  const b = el('button', `btn small${cls ? ` ${cls}` : ''}`, text);
  b.type = 'button'; b.disabled = npmState.busy;
  b.addEventListener('click', onClick);
  return b;
}

function npmRow(r, n, failed, made) {
  const reachableHidden = (r.status === 'exists' || r.status === 'linked') && (r.hidden || r.off);
  const warn = reachableHidden || r.status === 'orphan';
  const look = r.status === 'orphan' ? 'differs' : r.status === 'linked' ? 'exists' : r.status;
  const row = el('div', `npm-row npm-${look}${warn ? ' npm-warn' : ''}${r.off ? ' npm-off' : ''}`);
  if (r.status === 'new' && !r.off) {
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = npmState.picked.has(r.id);
    cb.setAttribute('aria-label', `Create ${r.domain}`);
    cb.addEventListener('change', () => { if (cb.checked) npmState.picked.add(r.id); else npmState.picked.delete(r.id); npmState.cleared = !npmState.picked.size; render(); });
    row.append(cb);
  } else row.append(el('span', 'npm-pad'));

  const main = el('div', 'npm-main');
  main.append(el('div', 'npm-domain', r.domain), el('div', 'npm-target', `→ ${r.target}${r.name ? `  ·  ${r.name}` : ''}${r.self ? '  ·  this homepage' : ''}${r.proxyName ? `  ·  renamed from ${r.defaultName}` : ''}`));
  const renaming = npmState.renaming && npmState.renaming.id === r.id;
  const note = (t, cls) => main.append(el('div', `npm-note${cls ? ` ${cls}` : ''}`, t));
  if (failed.get(r.id)) note(failed.get(r.id), 'bad');
  if (reachableHidden && r.hidden) note('Hidden from the homepage, but this proxy host still lets anyone reach it from the internet. Remove it if it should not be reachable.', 'bad');
  else if (r.hidden && r.status === 'new' && !r.off) note('Hidden from the homepage, so it is not ticked and never created automatically.', 'info');
  if (r.off && r.status === 'new') note('Set to no proxy: never created, automatically or by Create.', 'info');
  else if (r.off) note('Set to no proxy, but a host for it exists in Nginx Proxy Manager.', 'bad');
  if (r.status === 'orphan') note(r.detail, 'bad');
  else if (r.detail) note(r.detail, r.adopted || (r.status === 'linked' && !(r.hidden || r.off)) ? 'info' : '');
  if (r.alsoServes && r.alsoServes.length) note(`This proxy host also answers for ${r.alsoServes.join(', ')}. Removing it removes ${r.alsoServes.length === 1 ? 'that address' : 'those addresses'} too.`, 'info');
  if (r.self && r.status === 'new' && !r.off) note('This homepage itself. It is never created automatically or by Add all missing; Create puts it on the internet at this address (it still asks for the password there).', 'info');
  else if (r.noAuto && !r.off && r.status === 'new') note('Never created automatically. Create or Add all missing still can.', 'info');
  if (r.status === 'new' && r.auto && n.auto) note('Will be created automatically at the next check.', 'info');

  const acts = el('div', 'npm-acts');
  if (renaming) {
    main.append(npmRenameBox(r, n));
  } else if (npmState.confirm === r.id) {
    // A host that points elsewhere probably serves something else of yours: say exactly what stops working.
    if (r.self) note(`This is the homepage itself: removing its host means ${r.domain} no longer opens this page from the internet (your home network is unaffected).`, 'bad');
    if (r.status === 'differs') note(`Removing it stops ${r.domain} reaching ${r.elsewhere || 'where it points now'}${r.alsoServes && r.alsoServes.length ? `, and removes ${r.alsoServes.join(', ')} as well` : ''}. ${r.name} is set to never auto-create afterwards; use Create to give it its own host.`, 'bad');
    acts.append(el('span', 'npm-ask', r.status === 'differs' ? 'Delete it anyway?' : 'Delete from NPM?'));
    acts.append(npmButton('Remove', 'danger', () => npmCall('remove', r.status === 'orphan' || r.status === 'linked' ? { hosts: [r.hostId] } : { ids: [r.id] })));
    acts.append(npmButton('Cancel', '', () => { npmState.confirm = null; render(); }));
  } else {
    if (r.status === 'exists' || r.status === 'orphan' || r.status === 'linked' || r.status === 'differs') {
      const rm = npmButton('Remove', 'danger', () => { npmState.confirm = r.id; render(); });
      rm.title = r.status === 'orphan' || r.status === 'linked' ? 'Delete this proxy host from Nginx Proxy Manager'
        : r.status === 'differs' ? 'Delete this proxy host from Nginx Proxy Manager. It points somewhere else, so whatever it serves now stops being reachable at this address'
          : 'Delete this proxy host from Nginx Proxy Manager. The app is set to never auto-create, so the timer does not put it back';
      acts.append(rm);
    }
    if (r.status === 'new' || r.status === 'exists') {
      if (r.off) acts.append(npmButton('Allow proxy', '', () => npmCall('proxy', { id: r.id, allow: true })));
      else if (r.status === 'new') {
        const np = npmButton('No proxy', '', () => npmCall('proxy', { id: r.id, allow: false }));
        np.title = 'Never create a proxy host for this app, automatically or by Create';
        acts.append(np);
      }
    }
    // A shorter or friendlier name for the address (npm instead of nginxproxymanager).
    if (r.defaultName !== undefined) {
      const b = npmButton('Rename', '', () => npmRenameOpen(r));
      b.title = `Use another name in this app's address instead of ${r.proxyName ? `"${r.proxyName}"` : 'its container name'}`;
      acts.append(b);
    }
    // Per app: may automatic creation make this one? Off still lets Create and Add all missing make it.
    // (Not for this homepage: it is never created automatically, see the note on its row.)
    if ((r.status === 'new' || r.status === 'exists' || r.status === 'differs') && !r.off && !r.self) {
      const lab = el('label', 'px-autotoggle');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !r.noAuto; cb.disabled = npmState.busy;
      cb.setAttribute('aria-label', `Create ${r.domain} automatically`);
      cb.addEventListener('change', () => npmCall('proxy', { id: r.id, auto: cb.checked }, true));
      lab.append(cb, 'Auto-create');
      lab.title = cb.checked
        ? `Automatic creation may make this host${n.auto ? '' : ' (automatic creation is off at the moment)'}. Untick to never create it automatically.`
        : 'Never created automatically. Tick to let automatic creation make it again.';
      acts.append(lab);
    }
  }
  let badge = { new: 'missing', exists: 'in place', differs: 'differs', duplicate: 'duplicate', linked: 'other address', orphan: 'no container' }[r.status];
  if (r.adopted) badge = 'in place (own name)';
  if (r.status === 'new' && r.off) badge = 'no proxy';
  if (reachableHidden) badge = 'reachable';
  if (made.has(r.id)) badge = 'created';
  row.append(main, acts, el('span', 'npm-badge', badge));
  return row;
}

// Which list a row belongs in. "attention" is anything reachable from the internet that probably should not be.
function npmKind(r) {
  if (((r.status === 'exists' || r.status === 'linked') && (r.hidden || r.off)) || r.status === 'orphan') return 'attention';
  if (r.status === 'linked') return 'inplace';
  if (r.off) return 'noproxy';
  if (r.status === 'new') return 'missing';
  if (r.status === 'exists') return 'inplace';
  if (r.status === 'differs') return 'elsewhere';
  return 'other';
}
const NPM_FILTERS = [
  ['all', 'All'], ['attention', 'Needs attention'], ['missing', 'Missing'], ['inplace', 'In place'], ['noproxy', 'No proxy'], ['elsewhere', 'Points elsewhere'], ['other', 'Duplicate address'],
];

// Saving one of the automatic-creation settings straight from the Proxies page.
async function npmSetOption(patch, what) {
  try {
    await api('PUT', 'api/options', { options: patch });
    setState.data = null; // the Settings page re-reads it next time
    toast(what);
    await load(true);
    if (patch.NPM_AUTO_SYNC || patch.NPM_AUTO_SCOPE) setTimeout(() => { if (state.proxies && !npmState.busy) npmCall('plan', undefined, true); }, 2500);
  } catch (e) { toast(e.message); }
}

function npmAutoControls(n) {
  const wrap = el('div', 'px-auto');
  const head = el('div', 'px-auto-row');
  const cb = el('input'); cb.type = 'checkbox'; cb.id = 'px-auto'; cb.checked = !!n.auto;
  cb.addEventListener('change', () => npmSetOption({ NPM_AUTO_SYNC: cb.checked }, cb.checked ? 'Automatic creation is on' : 'Automatic creation is off'));
  const sw = el('label', 'set-switch'); sw.htmlFor = 'px-auto';
  sw.append(cb, el('strong', null, 'Create proxy hosts automatically'));
  head.append(sw);
  wrap.append(head);

  const opts = el('div', 'px-auto-row');
  const scope = el('select'); scope.id = 'px-scope'; scope.disabled = !n.auto;
  for (const [v, t] of [['new', 'only for containers added from now on'], ['all', 'for every app with a web page (fills in missing ones)']]) {
    const o = el('option', null, t); o.value = v; if ((n.scope || 'new') === v) o.selected = true; scope.append(o);
  }
  scope.addEventListener('change', () => npmSetOption({ NPM_AUTO_SCOPE: scope.value }, 'Saved'));
  const mins = el('input'); mins.type = 'number'; mins.id = 'px-minutes'; mins.min = '1'; mins.max = '1440'; mins.value = String(n.minutes || 10); mins.disabled = !n.auto;
  // Saved when you leave the box or press Enter, not on every keystroke.
  mins.addEventListener('change', () => { const v = Number(mins.value); if (v >= 1) npmSetOption({ NPM_SYNC_MINUTES: v }, 'Saved'); });
  const l1 = el('label', 'px-inline'); l1.htmlFor = 'px-scope'; l1.append('Create them ', scope);
  const l2 = el('label', 'px-inline'); l2.htmlFor = 'px-minutes'; l2.append('checking every ', mins, ' min');
  opts.append(l1, l2);
  wrap.append(opts);
  wrap.append(el('p', 'hint', n.auto
    ? 'On. Apps hidden from the homepage, apps set to no proxy and apps with Auto-create unticked are always skipped, and nothing is ever removed automatically.'
    : 'Off: nothing is created until you press Create below. Turning it on never removes anything, and skips hidden apps, apps set to no proxy and apps with Auto-create unticked.'));
  return wrap;
}

function npmGoSettings(e) {
  if (e) e.preventDefault();
  setState.group = 'npm';
  showView('settings');
}

// The Proxies page.
function proxiesPage(d) {
  const n = d.npm;
  const box = el('section', 'remote-box npm-box px-page');
  box.append(el('h3', 'npm-title', 'Proxy hosts'));
  if (!n.configured) {
    box.append(el('p', 'hint', "Nginx Proxy Manager is not set up yet. Add its admin address, a user and a password in Settings (use a separate NPM user that can manage Proxy Hosts) and this page can create and remove the proxy hosts for your apps. The address is NPM's own admin page, usually port 7818 — not the port it proxies your sites on."));
    const go = el('button', 'btn primary', 'Open Nginx Proxy Manager settings'); go.type = 'button';
    go.addEventListener('click', npmGoSettings);
    box.append(go);
    return box;
  }
  box.append(connLine('npm', 'Nginx Proxy Manager'));
  box.append(el('p', 'hint', `A proxy host in ${n.url} sends an app's internet address to ${n.forwardHost || 'the server'} on its port. Anyone who knows or guesses that address can reach the app, whether or not its tile is on your homepage — so this is where you decide which apps can be reached from the internet.`));
  box.append(npmAutoControls(n));

  const p = npmState.plan;
  const bar = el('div', 'npm-bar');
  const check = el('button', 'btn', npmState.busy ? 'Working…' : (p ? 'Check again' : 'Check Nginx Proxy Manager'));
  check.type = 'button'; check.disabled = npmState.busy;
  check.addEventListener('click', () => npmCall('plan'));
  bar.append(check);
  // Add all: every missing host for an app on the homepage that is not set to no proxy (the server works
  // the list out again). Remove all: every host this page can remove, after a confirmation listing them.
  // This homepage's own row is in neither: putting it on the internet, or taking it off, is a choice of its own.
  const addable = p ? p.rows.filter((r) => r.status === 'new' && !r.off && !r.hidden && !r.self) : [];
  const removable = p ? p.rows.filter((r) => !r.self && (r.status === 'exists' || r.status === 'differs' || r.status === 'linked' || r.status === 'orphan')) : [];
  if (p && p.rows.some((r) => r.status === 'new' && !r.off)) {
    const go = el('button', 'btn primary', `Create ${npmState.picked.size} selected`);
    go.type = 'button'; go.disabled = npmState.busy || !npmState.picked.size;
    go.title = 'Create proxy hosts for the ticked apps';
    go.addEventListener('click', () => npmCall('sync', { ids: [...npmState.picked] }));
    bar.append(go);
    // One button: clears the ticks, and once there are none, ticks them all again.
    const some = npmState.picked.size > 0;
    if (some || addable.length) {
      const flip = el('button', 'btn', some ? 'Select none' : 'Select all');
      flip.type = 'button'; flip.id = 'px-flip'; flip.disabled = npmState.busy;
      flip.title = some ? 'Untick every app' : 'Tick every missing app on your homepage';
      flip.addEventListener('click', () => { npmState.picked = new Set(some ? [] : npmTickable(p.rows)); npmState.cleared = some; render(); $('#px-flip')?.focus(); });
      bar.append(flip);
    }
  }
  if (addable.length) {
    const all = el('button', 'btn', `Add all missing (${addable.length})`);
    all.type = 'button'; all.disabled = npmState.busy;
    all.title = 'Create a proxy host for every app on your homepage that does not have one. Hidden apps and apps set to no proxy are skipped.';
    all.addEventListener('click', () => { npmState.confirm = '__add'; render(); });
    bar.append(all);
  }
  if (removable.length) {
    const rmAll = el('button', 'btn danger', `Remove all (${removable.length})`);
    rmAll.type = 'button'; rmAll.disabled = npmState.busy;
    rmAll.title = 'Delete every proxy host listed here from Nginx Proxy Manager (asks first)';
    rmAll.addEventListener('click', () => { npmState.confirm = '__all'; render(); });
    bar.append(rmAll);
  }
  box.append(bar);
  // Add all opens every listed app to the internet, so it asks first too and names them.
  if (p && npmState.confirm === '__add' && addable.length) {
    const ask = el('div', 'px-confirm px-confirm-add');
    ask.append(el('strong', null, `Create ${addable.length} proxy host${addable.length === 1 ? '' : 's'} in Nginx Proxy Manager?`));
    const skipped = p.rows.filter((r) => r.status === 'new' && (r.off || r.hidden)).length;
    ask.append(el('p', null, `These become reachable from the internet: ${addable.map((r) => r.domain).join(', ')}.${skipped ? ` ${skipped} hidden or no-proxy app${skipped === 1 ? ' is' : 's are'} left out.` : ''}`));
    const btns = el('div', 'npm-bar');
    btns.append(npmButton(`Create ${addable.length}`, 'primary', () => npmCall('sync', {})));
    btns.append(npmButton('Cancel', '', () => { npmState.confirm = null; render(); }));
    ask.append(btns);
    box.append(ask);
  }
  if (p && npmState.confirm === '__all' && removable.length) {
    const c = {};
    for (const r of removable) c[r.status] = (c[r.status] || 0) + 1;
    const ask = el('div', 'px-confirm');
    ask.append(el('strong', null, `Remove all ${removable.length} proxy host${removable.length === 1 ? '' : 's'} from Nginx Proxy Manager?`));
    ask.append(el('p', null, [
      `These addresses stop working from the internet: ${removable.map((r) => r.domain).join(', ')}.`,
      c.differs ? `${c.differs} of them ${c.differs === 1 ? 'points' : 'point'} somewhere other than your app, so whatever ${c.differs === 1 ? 'it serves' : 'they serve'} stops too.` : '',
      'Each of these apps is set to never auto-create, so the automatic-creation timer does not put them back. Add all missing (or Create) still can.',
    ].filter(Boolean).join(' ')));
    const btns = el('div', 'npm-bar');
    btns.append(npmButton(`Remove all ${removable.length}`, 'danger', () => npmCall('remove', { all: true })));
    btns.append(npmButton('Cancel', '', () => { npmState.confirm = null; render(); }));
    ask.append(btns);
    box.append(ask);
  }
  if (p && npmState.checkedAt) {
    box.append(el('p', 'hint px-checked', `Last checked ${npmState.checkedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}: ${npmSummary(p.rows)}. Checking asks Nginx Proxy Manager for its hosts right now and compares them with your containers; it does not create anything.`));
  }
  if (npmState.error) box.append(el('p', 'npm-error', npmState.error));
  if (!p) {
    if (!npmState.busy && !npmState.error) box.append(el('p', 'hint', 'Press Check to see every app and what Nginx Proxy Manager has for it.'));
    return box;
  }

  const rows = p.rows;
  if (!rows.length) {
    box.append(el('p', 'hint', 'Nothing here yet: no app has both a web page and an internet address. Set the main domain (Settings → Reaching apps from the internet), or give an app its own Remote URL.'));
    return box;
  }
  const count = { all: rows.length };
  for (const r of rows) { const k = npmKind(r); count[k] = (count[k] || 0) + 1; }
  if (count.attention) {
    box.append(el('p', 'npm-error', `${count.attention} proxy host${count.attention === 1 ? ' is' : 's are'} reachable from the internet for ${count.attention === 1 ? 'an app' : 'apps'} you hid, set to no proxy, or that no longer exist${count.attention === 1 ? 's' : ''}. Remove ${count.attention === 1 ? 'it' : 'them'} if ${count.attention === 1 ? 'it' : 'they'} should not be reachable.`));
  }
  if (!NPM_FILTERS.some(([k]) => k === npmState.filter) || (npmState.filter !== 'all' && !count[npmState.filter])) npmState.filter = count.attention ? 'attention' : 'all';
  const tabs = el('div', 'set-tabs px-filters');
  for (const [k, label] of NPM_FILTERS) {
    if (k !== 'all' && !count[k]) continue;
    const b = el('button', `btn set-tab${npmState.filter === k ? ' on' : ''}${k === 'attention' ? ' px-attn' : ''}`, `${label} `);
    b.type = 'button';
    b.append(el('span', 'px-count', String(count[k])));
    b.addEventListener('click', () => { npmState.filter = k; npmState.confirm = null; render(); });
    tabs.append(b);
  }
  box.append(tabs);

  const failed = new Map((npmState.results || []).filter((x) => !x.ok).map((x) => [x.id, x.error]));
  const made = new Set(npmState.kind === 'sync' ? (npmState.results || []).filter((x) => x.ok).map((x) => x.id) : []);
  const rank = { attention: 0, missing: 1, inplace: 2, noproxy: 3, elsewhere: 4, other: 5 };
  const shown = rows.filter((r) => npmState.filter === 'all' || npmKind(r) === npmState.filter)
    .sort((a, b) => rank[npmKind(a)] - rank[npmKind(b)]);
  const list = el('div', 'npm-rows');
  for (const r of shown) list.append(npmRow(r, n, failed, made));
  box.append(list);

  const foot = el('p', 'hint');
  const a = el('a', 'app-pw-link', 'Settings'); a.href = '#'; a.addEventListener('click', npmGoSettings);
  foot.append('The Nginx Proxy Manager address, user, password and forward address are in ', a, '. A host under Points elsewhere answers for one of your apps\' addresses but sends the traffic somewhere else; nothing changes it automatically, but you can remove it.');
  box.append(foot);
  return box;
}

// In Edit mode: a pointer to the Proxies page, where the proxy hosts are managed now.
function npmPointer(d) {
  const n = d.npm;
  if (!n) return document.createDocumentFragment();
  const box = el('section', 'remote-box npm-box');
  box.append(el('h3', 'npm-title', 'Nginx Proxy Manager'));
  box.append(el('p', 'hint', n.configured
    ? 'Proxy hosts have their own page: see which apps can be reached from the internet, create the missing ones, and remove any you do not want reachable. It is the Proxies button at the top.'
    : 'Not set up. Add the Nginx Proxy Manager address, user and password in Settings, and a Proxies page appears for creating and removing proxy hosts.'));
  const b = el('button', 'btn', n.configured ? 'Open Proxies' : 'Open settings'); b.type = 'button';
  b.addEventListener('click', () => (n.configured ? showView('proxies') : npmGoSettings()));
  const bar = el('div', 'npm-bar'); bar.append(b);
  box.append(bar);
  return box;
}

const cfState = { busy: false, plan: null, results: null, error: '' };
async function cfCall(kind) {
  cfState.busy = true; cfState.error = ''; render();
  try {
    const r = await api('POST', `api/cloudflare/${kind}`, {});
    cfState.plan = r; cfState.results = r.results || null;
  } catch (e) { cfState.error = e.message; }
  cfState.busy = false; render();
}
function cfBox(d) {
  const c = d.cloudflare;
  if (!c) return document.createDocumentFragment();
  const box = el('section', 'remote-box npm-box');
  box.append(el('h3', 'npm-title', 'Cloudflare'));
  if (!c.configured) {
    box.append(el('p', 'hint', 'Optional, and not needed if your Cloudflare tunnel already works. For a new setup, fill in the Cloudflare settings (Settings → Cloudflare) and this panel can add the wildcard DNS record, the tunnel route and an Access login for your Remote domain. With a working tunnel, those settings are only worth filling in to see the tunnel\'s health.'));
    return box;
  }
  box.append(connLine('cloudflare', 'Connection'));
  if (!c.domain) { box.append(el('p', 'hint', 'Set the Remote domain above first; that is the domain this panel sets up.')); return box; }
  box.append(el('p', 'hint', `Sets up *.${c.domain} once: a wildcard DNS record, a tunnel route to ${c.service}${c.access ? ', and a Cloudflare Access login' : ''}. It only adds what is missing and never edits or deletes anything. If your tunnel already works, there's nothing you need to do here: Preview only shows what it would add, and nothing changes until you press Add.`));
  const bar = el('div', 'npm-bar');
  const prev = el('button', 'btn', cfState.busy ? 'Working…' : (cfState.plan ? 'Refresh preview' : 'Preview'));
  prev.type = 'button'; prev.disabled = cfState.busy;
  prev.addEventListener('click', () => cfCall('plan'));
  bar.append(prev);
  const p = cfState.plan;
  const todo = p ? p.rows.filter((r) => r.status === 'new').length : 0;
  if (todo) {
    const go = el('button', 'btn primary', `Add ${todo} item${todo === 1 ? '' : 's'}`);
    go.type = 'button'; go.disabled = cfState.busy;
    go.addEventListener('click', () => { if (confirm('Make these changes in your Cloudflare account?')) cfCall('apply'); });
    bar.append(go);
  }
  box.append(bar);
  if (cfState.error) box.append(el('p', 'npm-error', cfState.error));
  if (p) {
    const failed = new Map((cfState.results || []).filter((x) => !x.ok).map((x) => [x.step, x.detail]));
    const list = el('div', 'npm-rows');
    const label = { new: 'to add', exists: 'in place', differs: 'differs', error: 'problem' };
    for (const r of p.rows) {
      const row = el('div', `npm-row npm-${r.status === 'error' ? 'differs' : r.status}`);
      row.append(el('span', 'npm-pad'));
      const m = el('div', 'npm-main');
      m.append(el('div', 'npm-domain', r.label), el('div', 'npm-note', failed.get(r.step) || r.detail));
      row.append(m, el('span', 'npm-badge', label[r.status] || r.status));
      list.append(row);
    }
    box.append(list);
  }
  return box;
}

function newGroupForm() {
  const form = el('form', 'new-group');
  const input = el('input');
  input.placeholder = 'New group name';
  input.maxLength = 60;
  input.setAttribute('aria-label', 'New group name');
  const btn = el('button', 'btn', '+ Add group');
  btn.type = 'submit';
  form.append(input, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    await act(() => addGroup(name));
  });
  return form;
}

// A new group belongs on the page you are looking at.
const currentPage = () => { const p = (state.data && state.data.pages) || []; return p.length > 1 && p.includes(state.page) ? state.page : undefined; };
async function addGroup(name) {
  const page = currentPage();
  const r = await api('POST', 'api/groups', { name, page });
  if (!r.isNew && page && r.page !== page) toast(`“${r.name}” is already on the page “${r.page}”. Its page menu there can move it.`);
}
function showPage(p) {
  state.page = p;
  try { localStorage.setItem('uh-page', p); } catch { /* ignore */ }
}

async function act(fn) {
  try { await fn(); await load(); } catch (err) { showBanner(err.message); }
}

function renameGroup(from, to, order, input) {
  if (!to || to === from) { input.value = from; return; }
  if (order.includes(to) && !confirm(`“${to}” already exists. Merge “${from}” into it?`)) { input.value = from; return; }
  act(() => api('POST', 'api/groups/rename', { from, to }));
}

// The next group in that direction that is on the same page (the others aren't on screen).
function neighborIdx(order, idx, dir) {
  const pageOf = state.pageOf || (() => '');
  for (let j = idx + dir; j >= 0 && j < order.length; j += dir) if (pageOf(order[j]) === pageOf(order[idx])) return j;
  return -1;
}
function moveGroup(order, idx, dir) {
  const j = neighborIdx(order, idx, dir);
  if (j < 0) return;
  const next = order.slice();
  [next[idx], next[j]] = [next[j], next[idx]];
  act(() => api('PUT', 'api/groups', { order: next }));
}

function pageSelect(g) {
  const pages = (state.data && state.data.pages) || [];
  if (pages.length < 2) return null;
  const sel = el('select', 'layout-select');
  sel.title = `Which page “${g}” appears on`;
  sel.setAttribute('aria-label', `Page for group ${g}`);
  for (const p of pages) { const o = el('option', null, p); o.value = p; sel.append(o); }
  sel.value = (state.pageOf && state.pageOf(g)) || pages[0];
  sel.addEventListener('change', () => act(() => api('PUT', 'api/groups/page', { name: g, page: sel.value })));
  return sel;
}

function renderTabs(pages, on, order, byGroup, pageOf) {
  const nav = $('#tabs');
  nav.replaceChildren();
  nav.hidden = !on && !(pages.length > 1 && !state.query.trim());
  if (nav.hidden) return;
  for (const p of pages) {
    const b = el('button', 'tab', p);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    const active = p === state.page;
    b.setAttribute('aria-selected', String(active));
    if (active) b.classList.add('active');
    // Over the internet, hide pages with nothing to show. At home an empty page keeps its tab, or a page you
    // just made would seem to be gone.
    const has = order.some((g) => pageOf(g) === p && byGroup.get(g).length);
    if (!has && state.data.remote) b.hidden = true;
    b.addEventListener('click', () => { showPage(p); render(); });
    tabDrop(b, p);
    nav.append(b);
  }
}

function pinnedSection(list) {
  const section = el('section', 'group pinned');
  section.append(el('h2', null, '★ Pinned'));
  const grid = tileGrid('grid');
  for (const i of list) {
    const li = el('li');
    li.append(tile(i, 'grid'));
    const href = safeHref(resolveHost(i.url || ''));
    if (href) { li.classList.add('has-copy'); li.append(copyButton(i, href)); }
    attachTip(li, i);
    grid.append(li);
  }
  section.append(grid);
  return section;
}

function pinButton(i) {
  const b = el('button', 'tile-pin', i.pinned ? '★' : '☆');
  b.type = 'button';
  b.title = i.pinned ? `Unpin ${i.name}` : `Pin ${i.name} to the top of every page`;
  b.setAttribute('aria-pressed', String(!!i.pinned));
  b.addEventListener('click', () => act(() => api('PUT', `api/${i.kind === 'app' ? 'apps' : 'links'}/${encodeURIComponent(i.id)}/pinned`, { pinned: !i.pinned })));
  return b;
}

function deleteGroup(name, count, moveTo) {
  const msg = count
    ? `Delete “${name}”? Its ${count} item${count === 1 ? '' : 's'} will move to “${moveTo}”.`
    : `Delete the empty group “${name}”?`;
  if (!confirm(msg)) return;
  act(() => api('POST', 'api/groups/delete', { name, moveTo }));
}

function makeDraggable(li, i) {
  li.draggable = true;
  li.classList.add('draggable');
  li.querySelector('a.tile').draggable = false; // drag the whole card, not the link URL
  li.addEventListener('dragstart', (e) => {
    state.dragging = true;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: i.kind, id: i.id, from: i.group }));
    e.dataTransfer.setData('text/plain', i.name);
    requestAnimationFrame(() => li.classList.add('dragging'));
  });
  li.addEventListener('dragend', () => {
    state.dragging = false;
    li.classList.remove('dragging');
    document.querySelectorAll('.drop-target').forEach((s) => s.classList.remove('drop-target'));
  });
}

function makeDropTarget(section, group) {
  const ours = (e) => e.dataTransfer && [...e.dataTransfer.types].includes(DRAG_TYPE);
  section.addEventListener('dragover', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    section.classList.add('drop-target');
  });
  section.addEventListener('dragleave', (e) => {
    if (!section.contains(e.relatedTarget)) section.classList.remove('drop-target');
  });
  section.addEventListener('drop', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    section.classList.remove('drop-target');
    let t;
    try { t = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); } catch { return; }
    if (t.from === group) return;
    act(() => api('PUT', 'api/move', { kind: t.kind, id: t.id, group }));
  });
}

/* ------------------------------------------------------------ Copy links */

const COPY_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>';

// Copy choices for a link — root address only, never the path or query:
//   "http://192.168.5.105:8989", "http://192.168.5.105", "192.168.5.105:8989"
function copyOptions(href) {
  let u;
  try { u = new URL(href); } catch { return [['Copy URL', href]]; }
  const scheme = `${u.protocol}//`;
  const opts = [];
  if (u.port) {
    opts.push(['Copy with port', u.origin]);
    opts.push(['Copy without port', `${scheme}${u.hostname}`]);
  } else {
    opts.push(['Copy URL', u.origin]);
  }
  opts.push([`Copy without ${scheme}`, u.host]); // host includes :port when there is one
  return opts;
}

function copyButton(i, href) {
  const b = el('button', 'copy-btn');
  b.type = 'button';
  b.innerHTML = COPY_SVG;
  const opts = copyOptions(href);
  const label = `Copy ${i.name} address`;
  b.title = label;
  b.setAttribute('aria-label', label);
  if (opts.length > 1) b.setAttribute('aria-haspopup', 'menu');
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (opts.length > 1) toggleCopyMenu(b, opts);
    else copyText(opts[0][1]);
  });
  return b;
}

function toggleCopyMenu(anchor, opts) {
  const menu = $('#copy-menu');
  if (!menu.hidden && menu.anchor === anchor) { closeCopyMenu(); return; }
  closeCopyMenu(); // a different tile's menu may be open
  menu.replaceChildren();
  for (const [label, url] of opts) {
    const item = el('button', 'copy-item');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.append(el('span', 'copy-label', label), el('span', 'copy-url', url));
    item.addEventListener('click', () => { closeCopyMenu(); copyText(url); });
    menu.append(item);
  }
  menu.anchor = anchor;
  menu.hidden = false;
  anchor.setAttribute('aria-expanded', 'true');
  // Position under the button, kept inside the viewport.
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  let left = Math.min(r.right - w, window.innerWidth - w - 8);
  left = Math.max(8, left);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.querySelector('button').focus();
}

function closeCopyMenu() {
  const menu = $('#copy-menu');
  if (menu.hidden) return;
  menu.hidden = true;
  if (menu.anchor) menu.anchor.setAttribute('aria-expanded', 'false');
  menu.anchor = null;
}

async function copyText(text) {
  let ok = false;
  // navigator.clipboard only exists on https:// or localhost; a LAN http:// page needs the fallback.
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); ok = true; } catch { /* fall through */ }
  }
  if (!ok) {
    const ta = el('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  toast(ok ? `Copied ${text}` : `Couldn't copy — ${text}`);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, Math.min(9000, 2200 + String(msg).length * 45));
}

document.addEventListener('click', (e) => {
  const menu = $('#copy-menu');
  if (!menu.hidden && !menu.contains(e.target)) closeCopyMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#copy-menu').hidden) { const a = $('#copy-menu').anchor; closeCopyMenu(); if (a) a.focus(); }
});
window.addEventListener('scroll', closeCopyMenu, { passive: true });
window.addEventListener('resize', closeCopyMenu);

/* ----------------------------------------------------------------- Tiles */

function iconEl(i) {
  const wrap = el('div', 'icon');
  const letter = () => {
    wrap.replaceChildren();
    wrap.classList.add('letter');
    wrap.textContent = ((i.name || '?').trim()[0] || '?').toUpperCase();
    wrap.style.setProperty('--hue', hash(i.name) % 360);
  };
  const src = safeIconUrl(i.icon || '');
  if (src) {
    const img = new Image();
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onerror = letter;
    img.src = resolveHost(src);
    wrap.append(img);
  } else {
    letter();
  }
  return wrap;
}

/*
 * Tell the server a tile was opened, so the Visitors page can show which apps actually get used.
 * sendBeacon is made for exactly this: the browser posts it in the background and it still arrives when
 * the click is navigating this tab away. It is fire and forget — a failure must never delay the click.
 */
function noteOpen(id) {
  if (!id || !state.data || !state.data.analytics || !state.data.analytics.enabled) return;
  const body = JSON.stringify({ id });
  try {
    if (navigator.sendBeacon && navigator.sendBeacon('api/click', new Blob([body], { type: 'application/json' }))) return;
  } catch { /* fall through to fetch */ }
  try {
    fetch('api/click', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch { /* never block opening the app */ }
}

function tile(i, layout) {
  const look = tileLookFor(layout);
  const href = safeHref(resolveHost(i.url || ''));
  const a = el('a', 'tile');
  a.dataset.state = i.state || '';
  if (i.hidden) a.classList.add('is-hidden');
  if (!href) a.classList.add('no-url');

  if (state.edit) {
    a.href = '#';
    a.addEventListener('click', (e) => { e.preventDefault(); openEditor(i); });
  } else if (href) {
    a.href = href;
    if (state.data.newTab) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    a.addEventListener('click', () => noteOpen(i.id));
  } else {
    a.setAttribute('aria-disabled', 'true');
    a.title = 'No web UI detected — use Edit to add a URL';
  }

  const text = el('div', 'text');
  const name = el('span', 'name', i.name);
  let icon = iconEl(i);
  if (look.status === 'icon' || !look.name) { const box = el('div', 'icon-box'); box.append(icon); icon = box; }
  if (i.health) a.dataset.health = i.health;

  // Over the internet each tile shows the address it opens, so it is plain whether it is an internet or a
  // home-network link (and that the Links switch at the top changed something).
  const subText = state.data.remote || i.showHost ? (hostOf(href) || i.description) : i.description || (i.kind === 'app' ? shortImage(i.image) : hostOf(href));
  const sub = el('span', 'sub', subText);
  if (i.remoteStatus) {
    const r = i.remoteStatus;
    const rd = el('span', 'rdot');
    rd.dataset.s = r.s;
    rd.title = `Remote address: ${r.s === 'up' ? 'answering' : r.s === 'warn' ? 'answers 404 (is there a proxy host for it?)' : 'not answering'}${r.code ? ` (HTTP ${r.code}${r.ms ? `, ${r.ms} ms` : ''})` : r.error ? ` (${r.error})` : ''}`;
    // Without the detail line, only a problem is worth a dot in front of the title.
    if (look.detail) sub.prepend(rd); else if (r.s !== 'up') name.prepend(rd);
  }
  if (i.update) {
    const u = el('span', 'upd', '↑');
    u.title = 'A newer image is available';
    if (look.name) name.append(u); else icon.append(u);
  }
  if (!look.name) name.classList.add('sr-only'); // still read out, and still in the hover summary
  text.append(name);
  if (look.detail) text.append(sub);
  text.append(...tileFacts(i, look));
  if (!look.name && text.children.length === 1) text.classList.add('sr-only');

  const status = i.kind === 'app' ? tileStatus(i, look) : null;
  if (status && look.status === 'icon') icon.append(status);
  if (status && look.status === 'name') name.prepend(status);
  if (status && look.status === 'above') text.prepend(status);
  a.append(icon, text);
  if (status && look.status === 'below') (look.arrange === 'above' ? a : text).append(status);
  if (status && ['end', 'corner', 'edge'].includes(look.status)) a.append(status);
  return a;
}

function visibilityButton(i) {
  const btn = el('button', 'tile-action', i.hidden ? 'Show' : 'Remove');
  btn.type = 'button';
  btn.title = i.hidden ? `Put ${i.name} back on the homepage` : `Remove ${i.name} from the homepage (it's remembered)`;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api('PUT', `api/apps/${encodeURIComponent(i.id)}/hidden`, { hidden: !i.hidden });
      await load();
    } catch (err) {
      showBanner(err.message);
      btn.disabled = false;
    }
  });
  return btn;
}

async function forget(mi) {
  if (!confirm(`Forget saved settings for “${mi.name}”?`)) return;
  try {
    await api('DELETE', `api/apps/${encodeURIComponent(mi.id)}`);
    await load();
  } catch (err) {
    showBanner(err.message);
  }
}

function shortImage(image) {
  if (!image || image.startsWith('sha256:')) return '';
  return image.split('@')[0].split('/').pop();
}

function hostOf(u) {
  try { return new URL(u).host; } catch { return ''; }
}

/* ----------------------------------------------------------------- Editor */

function openEditor(i) {
  if (i.builtin) {
    alert('The built-in Unraid link can be turned off with SHOW_UNRAID_LINK=false.');
    return;
  }
  state.editing = i;
  const f = $('#editor-form');
  const isNew = i.kind === 'link' && !i.id;
  $('#editor-title').textContent = isNew ? 'Add link' : `Edit ${i.kind === 'app' ? i.auto.name : i.name}`;
  $('#editor-sub').textContent = i.kind === 'app'
    ? `Container ${i.id} · ${i.image}${i.urlSource ? ` · URL from ${i.urlSource}` : ''}`
    : 'Custom link';

  for (const k of ['name', 'url', 'remoteUrl', 'tailnetUrl', 'icon', 'group', 'description', 'summary']) {
    const input = f.elements[k];
    if (i.kind === 'app') {
      input.value = (i.custom && i.custom[k]) || '';
      input.placeholder = (i.auto && i.auto[k]) || '';
    } else {
      input.value = i[k] || '';
      input.placeholder = k === 'url' ? 'http://[HOST]:8080/' : k === 'remoteUrl' ? 'https://app.example.com/' : k === 'tailnetUrl' ? 'https://app.tail1234.ts.net/' : '';
    }
  }
  f.elements.name.required = i.kind === 'link';
  f.elements.url.required = i.kind === 'link';
  f.elements.hidden.checked = !!i.hidden;
  f.elements.pinned.checked = !!i.pinned;
  $('#icon-note').textContent = '';

  const reset = $('#editor-reset');
  reset.hidden = isNew || (i.kind === 'app' && !Object.keys(i.custom || {}).length && !i.hidden);
  reset.textContent = i.kind === 'app' ? 'Reset to detected' : 'Delete link';

  $('#editor-error').hidden = true;
  $('#editor').showModal();
  f.elements.name.focus();
}

async function saveEditor(e) {
  e.preventDefault();
  const i = state.editing;
  const f = $('#editor-form');
  const body = {};
  for (const k of ['name', 'url', 'remoteUrl', 'tailnetUrl', 'icon', 'group', 'description', 'summary']) body[k] = f.elements[k].value.trim();
  body.hidden = f.elements.hidden.checked;
  body.pinned = f.elements.pinned.checked;
  try {
    // A group typed here for the first time is made first, so it lands on this page and not the first one.
    if (body.group && currentPage() && !(state.data.groups || []).includes(body.group)) await addGroup(body.group);
    if (i.kind === 'app') await api('PUT', `api/apps/${encodeURIComponent(i.id)}`, body);
    else if (i.id) await api('PUT', `api/links/${encodeURIComponent(i.id)}`, body);
    else await api('POST', 'api/links', body);
    $('#editor').close();
    await load();
  } catch (err) {
    const p = $('#editor-error');
    p.textContent = err.message;
    p.hidden = false;
  }
}

async function resetEditor() {
  const i = state.editing;
  if (i.kind === 'link' && !confirm(`Delete the link “${i.name}”?`)) return;
  if (i.kind === 'app' && !confirm(`Reset “${i.name}” to its detected name, link and icon, and show it on the homepage?`)) return;
  try {
    if (i.kind === 'app') await api('DELETE', `api/apps/${encodeURIComponent(i.id)}`);
    else await api('DELETE', `api/links/${encodeURIComponent(i.id)}`);
    $('#editor').close();
    await load();
  } catch (err) {
    const p = $('#editor-error');
    p.textContent = err.message;
    p.hidden = false;
  }
}

/* ----------------------------------------------------------------- Wiring */

$('#search').addEventListener('input', (e) => { state.query = e.target.value; render(); });
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const first = $('#groups a.tile:not(.no-url)');
    if (first && !state.edit) first.click();
  } else if (e.key === 'Escape') {
    e.target.value = ''; state.query = ''; render(); e.target.blur();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && !$('#editor').open) {
    e.preventDefault();
    $('#search').focus();
  }
});

$('#edit-toggle').addEventListener('click', () => {
  closeCopyMenu();
  state.edit = !state.edit;
  $('#edit-toggle').textContent = state.edit ? 'Done' : 'Edit';
  $('#edit-toggle').setAttribute('aria-pressed', String(state.edit));
  render();
  if (!state.edit) load(true); // catch up on anything that changed while editing
});
/*
 * The pages that take over from the tiles: Visitors, Settings and Proxies. One is open at a time (or none,
 * which is the apps). Opening one leaves Edit mode; each header button opens its page, and reads "Apps"
 * while that page is open, to go back.
 */
function showView(name) {
  closeCopyMenu();
  const was = VIEWS.find((v) => state[v]);
  for (const v of VIEWS) state[v] = v === name;
  if (name && state.edit) {
    state.edit = false;
    $('#edit-toggle').textContent = 'Edit';
    $('#edit-toggle').setAttribute('aria-pressed', 'false');
  }
  for (const v of VIEWS) $(`#${v}-toggle`).textContent = state[v] ? 'Apps' : VIEW_LABEL[v];
  if (name === 'settings') setLoad(true);
  render();
  // Proxies opens on a fresh look at Nginx Proxy Manager, rather than an empty list to press Check on.
  if (name === 'proxies' && !npmState.busy) npmCall('plan', undefined, true);
  if (was && !name) load(true);
}
const viewToggle = (name) => (on) => showView((on === undefined ? !state[name] : on) ? name : null);
const toggleVisitors = viewToggle('visitors');
const toggleSettings = viewToggle('settings');
const toggleProxies = viewToggle('proxies');
$('#visitors-toggle').addEventListener('click', () => toggleVisitors());
$('#settings-toggle').addEventListener('click', () => toggleSettings());
$('#proxies-toggle').addEventListener('click', () => toggleProxies());
for (const b of document.querySelectorAll('#link-mode button')) {
  b.addEventListener('click', () => {
    const now = b.dataset.lm, place = linkPlace(state.data);
    try { localStorage.setItem(place, now); } catch { state.linkChoices = { ...state.linkChoices, [place]: now }; }
    render();
  });
}
$('#add-link').addEventListener('click', () => openEditor({ kind: 'link', group: 'Links' }));
$('#page-layout').addEventListener('change', (e) => act(async () => {
  const v = e.target.value;
  if (v === 'free') await seedFreePositions(); // start from where the groups are now
  await api('PUT', 'api/settings', { pageLayout: v });
}));

const titleInput = $('#title-input');
titleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') titleInput.blur();
  else if (e.key === 'Escape') { titleInput.value = state.data.title; titleInput.blur(); }
});
titleInput.addEventListener('change', () => {
  const title = titleInput.value.trim();
  if (title === state.data.title) return;
  act(() => api('PUT', 'api/settings', { title })); // blank = back to the TITLE variable
});
$('#editor-form').addEventListener('submit', saveEditor);
$('#icon-upload').addEventListener('click', () => $('#icon-file').click());
$('#icon-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const note = $('#icon-note');
  note.textContent = 'Uploading…';
  try {
    const r = await fetch('api/icons', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Upload failed');
    $('#editor-form').elements.icon.value = j.url;
    note.textContent = 'Uploaded. Save to use it.';
  } catch (err) { note.textContent = err.message; }
});
$('#editor-cancel').addEventListener('click', () => $('#editor').close());
$('#editor-reset').addEventListener('click', resetEditor);

document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.edit && !busy()) load(true); });
// Don't refresh under the user while they're typing in an edit field or dragging a tile.
const busy = () => !!npmState.renaming || $('#editor').open || $('#tfa-dialog').open || state.dragging || npmState.busy || cfState.busy || ctlBusy || !$('#copy-menu').hidden || themeBusy() || $('#pw-dialog').open || $('#docker-dialog').open || $('#move-dialog').open ||
  (document.activeElement && document.activeElement.matches('#title-input, #page-layout, #groups input, #groups select'));
// No automatic refreshing while editing; the page only changes when you do something.
setInterval(() => { if (!document.hidden && !state.edit && !busy()) load(true); }, POLL_MS);
initThemeUI();
load();

/* --------------------------------------------------- Free-form group placement */

const GROUP_DRAG = 'application/x-unraid-home-group';
const SNAP = 8;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const applyPos = (s, p) => { s.style.left = `${p.x}%`; s.style.top = `${p.y}px`; s.style.width = `${p.w}%`; };

// Called when switching to free-form: remember each group's current spot so nothing jumps.
async function seedFreePositions() {
  const main = $('#groups');
  const cs = getComputedStyle(main), mr = main.getBoundingClientRect();
  const left = mr.left + parseFloat(cs.paddingLeft), top = mr.top + parseFloat(cs.paddingTop);
  const width = mr.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const have = state.data.positions || {};
  const positions = {};
  main.querySelectorAll(':scope > section.group:not(.missing)').forEach((s) => {
    if (have[s.dataset.group]) return;
    const r = s.getBoundingClientRect();
    positions[s.dataset.group] = { x: (r.left - left) / width * 100, y: r.top - top, w: r.width / width * 100 };
  });
  if (Object.keys(positions).length) await api('PUT', 'api/groups/positions', { positions });
}

function layoutFree(host) {
  const pos = state.data.positions || {};
  const secs = [...host.children];
  for (const s of secs) if (pos[s.dataset.group]) applyPos(s, pos[s.dataset.group]);
  // Groups with no saved spot (new ones) go in rows below everything else.
  const fresh = secs.filter((s) => !pos[s.dataset.group]);
  if (fresh.length) {
    let y = secs.filter((s) => pos[s.dataset.group]).reduce((m, s) => Math.max(m, s.offsetTop + s.offsetHeight), 0);
    if (y) y += 16;
    let col = 0, rowH = 0;
    for (const s of fresh) {
      applyPos(s, { x: col * 33.3, y, w: 32 });
      rowH = Math.max(rowH, s.offsetHeight);
      if (++col === 3) { col = 0; y += rowH + 16; rowH = 0; }
    }
  }
  fitCanvas(host);
  if (state.ro) state.ro.disconnect();
  state.ro = new ResizeObserver(() => fitCanvas(host));
  secs.forEach((s) => state.ro.observe(s));
  state.ro.observe(host);
}

function fitCanvas(host) {
  let bottom = 0;
  for (const s of host.children) bottom = Math.max(bottom, s.offsetTop + s.offsetHeight);
  host.style.height = `${bottom + 24}px`;
}

// Pointer drag of a group's grip (move) or corner handle (width), saved on release.
function freeDrag(handle, section, kind) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const host = section.parentElement;
    const W = host.getBoundingClientRect().width;
    const x0 = section.offsetLeft, y0 = section.offsetTop, w0 = section.offsetWidth;
    const sx = e.clientX, sy = e.clientY;
    state.dragging = true;
    section.classList.add('moving');
    const move = (ev) => {
      if (kind === 'move') {
        const x = clamp(x0 + ev.clientX - sx, 0, W - section.offsetWidth);
        section.style.left = `${(x / W * 100).toFixed(1)}%`;
        section.style.top = `${Math.max(0, Math.round((y0 + ev.clientY - sy) / SNAP) * SNAP)}px`;
      } else {
        const w = clamp(w0 + ev.clientX - sx, Math.max(160, W * 0.1), W - x0);
        section.style.width = `${(w / W * 100).toFixed(1)}%`;
      }
      fitCanvas(host);
    };
    const end = (ev) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      state.dragging = false;
      section.classList.remove('moving');
      if (ev.type === 'pointercancel') { load(); return; }
      const p = { x: section.offsetLeft / W * 100, y: section.offsetTop, w: section.offsetWidth / W * 100 };
      act(() => api('PUT', 'api/groups/positions', { positions: { [section.dataset.group]: p } }));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  });
}

// Stacked / side-by-side: drag a group by its grip onto another group to reorder.
function orderDrag(grip, section, g, order) {
  grip.addEventListener('mousedown', () => { section.draggable = true; });
  grip.addEventListener('mouseup', () => { section.draggable = false; });
  section.addEventListener('dragstart', (e) => {
    if (e.target !== section) return;
    state.dragging = true;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(GROUP_DRAG, g);
    e.dataTransfer.setData('text/plain', g);
    requestAnimationFrame(() => section.classList.add('dragging'));
  });
  section.addEventListener('dragend', (e) => {
    if (e.target !== section) return;
    section.draggable = false;
    state.dragging = false;
    section.classList.remove('dragging');
    document.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  });
  const ours = (e) => e.dataTransfer && [...e.dataTransfer.types].includes(GROUP_DRAG);
  section.addEventListener('dragover', (e) => {
    if (!ours(e) || section.classList.contains('dragging')) return;
    e.preventDefault();
    const r = section.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    section.classList.toggle('drop-before', before);
    section.classList.toggle('drop-after', !before);
  });
  section.addEventListener('dragleave', (e) => {
    if (!section.contains(e.relatedTarget)) section.classList.remove('drop-before', 'drop-after');
  });
  section.addEventListener('drop', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    const before = section.classList.contains('drop-before');
    section.classList.remove('drop-before', 'drop-after');
    const from = e.dataTransfer.getData(GROUP_DRAG);
    if (!from || from === g) return;
    const next = order.filter((x) => x !== from);
    next.splice(next.indexOf(g) + (before ? 0 : 1), 0, from);
    act(() => api('PUT', 'api/groups', { order: next }));
  });
}

/* ---------------------------------------------------------- Login / password */

$('#logout').addEventListener('click', async () => {
  try { await api('POST', 'api/logout', {}); } catch { /* going to the login page anyway */ }
  location.href = 'login';
});

const pwDialog = $('#pw-dialog');
function openPwDialog() {
  $('#pw-form').reset();
  $('#pw-error').hidden = true;
  pwDialog.showModal();
  $('#pw-form').elements.current.focus();
}
$('#change-pw').addEventListener('click', openPwDialog);

// Changing the password needs a real sign-in, which the home network doesn't ask for. Settings sends you to
// the login page and leaves a note in this tab, so the form opens when you come back.
const PW_NOTE = 'pw-after-login';
function signInToChangePw() {
  try { sessionStorage.setItem(PW_NOTE, String(Date.now())); } catch { /* you just press the button again */ }
  location.href = 'login';
}
function resumePwChange(d) {
  let at = 0;
  try { at = Number(sessionStorage.getItem(PW_NOTE)); sessionStorage.removeItem(PW_NOTE); } catch { return; }
  if (at && Date.now() - at < 10 * 60e3 && d.auth && d.auth.canChangePassword && !pwDialog.open) openPwDialog();
}
$('#pw-cancel').addEventListener('click', () => pwDialog.close());
$('#pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const err = (m) => { const p = $('#pw-error'); p.textContent = m; p.hidden = false; };
  if (f.next.value !== f.again.value) return err('The new passwords don’t match');
  try {
    await api('POST', 'api/password', { current: f.current.value, next: f.next.value });
    pwDialog.close();
    toast('Password changed. Other devices were signed out.');
  } catch (ex) { err(ex.message); }
});

/* ---------------------------------------------------------- Hover summary */

const tipEl = $('#tip');
let tipTimer = 0;

function hideTip() {
  clearTimeout(tipTimer);
  tipEl.hidden = true;
}

function showTip(li, i) {
  if (state.edit || state.dragging || !$('#copy-menu').hidden) return;
  const summary = i.summary || (i.kind === 'link' ? i.description : '');
  const meta = [];
  if (i.kind === 'app' && i.image) meta.push(i.image);
  if (i.kind === 'app' && i.status) meta.push(i.status);
  if (i.categories && i.categories.length) meta.push(i.categories.join(' · '));
  if (!summary && !meta.length && tileLook().name) return;
  tipEl.replaceChildren(el('strong', 'tip-name', i.name));
  if (summary) tipEl.append(el('p', 'tip-text', summary));
  for (const m of meta) tipEl.append(el('div', 'tip-meta', m));
  tipEl.style.visibility = 'hidden';
  tipEl.hidden = false;
  const r = li.getBoundingClientRect();
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const below = innerHeight - r.bottom >= h + 16 || r.top < h + 16;
  tipEl.style.left = `${clamp(r.left, 8, Math.max(8, innerWidth - w - 8))}px`;
  tipEl.style.top = `${below ? r.bottom + 8 : r.top - h - 8}px`;
  tipEl.style.visibility = '';
}

function attachTip(li, i) {
  li.addEventListener('mouseenter', () => { clearTimeout(tipTimer); tipTimer = setTimeout(() => showTip(li, i), 350); });
  li.addEventListener('mouseleave', hideTip);
  li.addEventListener('focusin', () => showTip(li, i));
  li.addEventListener('focusout', hideTip);
  li.addEventListener('mousedown', hideTip);
}
window.addEventListener('scroll', hideTip, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });


/* ---------------------------------------------------------------- Server stats strip */

const fmtBytes = (n) => {
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0, v = n;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};
const fmtUp = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };

function statChip(label, value, pct, title) {
  const c = el('span', 'stat');
  if (pct != null) { c.style.setProperty('--p', `${Math.max(0, Math.min(100, pct))}%`); c.classList.add('bar'); if (pct >= 90) c.classList.add('hot'); else if (pct >= 75) c.classList.add('warm'); }
  c.append(el('b', null, label), document.createTextNode(` ${value}`));
  if (title) c.title = title;
  return c;
}

function renderStats(d) {
  const box = $('#stats');
  renderAttention(d);
  const s = d.stats;
  const win = dockerHasWindow(d); // the Containers pill opens the Docker window
  if ((!s && !win) || state.query.trim()) { box.hidden = true; box.replaceChildren(); return; }
  const chips = [];
  if (s && s.cpu != null) chips.push(statChip('CPU', `${s.cpu}%`, s.cpu, `${s.cores} cores · load ${s.load.join(' / ')}`));
  if (s) chips.push(statChip('RAM', `${s.mem.usedPct}%`, s.mem.usedPct, `${fmtBytes(s.mem.usedBytes)} of ${fmtBytes(s.mem.totalBytes)}`));
  if (s && s.tempC != null) chips.push(statChip('Temp', `${s.tempC}°C`, null, 'Hottest CPU sensor'));
  for (const dk of (s && s.disks) || []) chips.push(statChip(dk.label, `${dk.usedPct}%`, dk.usedPct, `${fmtBytes(dk.usedBytes)} used of ${fmtBytes(dk.totalBytes)}`));
  if (win) {
    const n = (s && s.containers) || { running: d.apps.filter((a) => a.state === 'running').length, total: d.apps.length };
    const b = el('button', 'stat stat-btn'); b.type = 'button';
    b.append(el('b', null, 'Containers'), ` ${n.running}/${n.total}`);
    b.title = 'Running / total. Click for what they use and what happened lately';
    b.setAttribute('aria-haspopup', 'dialog');
    b.addEventListener('click', () => dockerOpen());
    chips.push(b);
  } else if (s && s.containers) chips.push(statChip('Containers', `${s.containers.running}/${s.containers.total}`, null, 'Running / total'));
  if (s) chips.push(statChip('Up', fmtUp(s.uptimeSec), null, 'Server uptime'));
  box.replaceChildren(...chips);
  box.hidden = false;
}


/* ----------------------------------------------------------------- Pages manager + backup (Edit mode) */

function pagesBox(d) {
  const box = el('section', 'remote-box');
  box.append(el('h3', 'npm-title', 'Pages'));
  const pages = d.pages || [];
  box.append(el('p', 'hint', pages.length > 1
    ? 'Tabs across the top. Use the page menu in each group\'s header to choose where it appears. Pinned tiles (★) show on every page.'
    : 'Optional. Add a second page to split the homepage into tabs (for example Media, Admin, Network).'));
  const list = el('div', 'sec-btns');
  for (const p of pages) {
    const row = el('span', 'sec-chip', p);
    const ren = el('button', 'tile-action-inline', '✎'); ren.type = 'button'; ren.title = `Rename “${p}”`;
    ren.addEventListener('click', () => { const to = prompt('Page name', p); if (to && to.trim() && to.trim() !== p) act(() => api('POST', 'api/pages/rename', { from: p, to: to.trim() })); });
    const del = el('button', 'tile-action-inline', '✕'); del.type = 'button'; del.title = `Delete “${p}” (its groups move to the first page)`;
    del.addEventListener('click', () => { if (confirm(`Delete the page “${p}”? Its groups move to another page.`)) act(() => api('POST', 'api/pages/delete', { name: p })); });
    row.append(' ', ren, del);
    list.append(row);
  }
  box.append(list);
  const form = el('form', 'new-group');
  const input = el('input'); input.placeholder = 'New page name'; input.maxLength = 30; input.setAttribute('aria-label', 'New page name');
  const add = el('button', 'btn', 'Add page'); add.type = 'submit';
  form.append(input, add);
  form.addEventListener('submit', (e) => { e.preventDefault(); const name = input.value.trim(); if (name) act(async () => showPage((await api('POST', 'api/pages', { name })).name)); });
  box.append(form);
  return box;
}

function backupBox(d) {
  const box = el('section', 'remote-box');
  box.append(el('h3', 'npm-title', 'Backup'));
  box.append(el('p', 'hint', 'Save your tiles, groups, pages, themes and settings to a file, or restore them from one (the current settings are kept as settings.json.bak first). Uploaded background and icon images and your password are not in the file; back up the whole /config folder (Unraid\'s appdata backup does this) to keep those.'));
  const bar = el('div', 'sec-btns');
  const ex = el('a', 'btn', 'Export settings'); ex.href = 'api/export'; ex.setAttribute('download', 'server-home-settings.json');
  const im = el('button', 'btn', 'Import settings…'); im.type = 'button';
  const file = el('input'); file.type = 'file'; file.accept = 'application/json,.json'; file.hidden = true;
  im.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files[0]; file.value = '';
    if (!f) return;
    if (!confirm(`Replace all current settings with “${f.name}”? The current ones are kept as settings.json.bak.`)) return;
    try {
      const r = await fetch('api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await f.text() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Import failed');
      toast(`Imported ${j.apps} apps, ${j.links} links, ${j.groups} groups`);
      await load();
    } catch (err) { showBanner(err.message); }
  });
  bar.append(ex, im, file);
  box.append(bar);
  return box;
}

/* ----------------------------------------------------------------- Installable app (PWA) */

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { /* optional */ });
}


/* ----------------------------------------------------------------- Container controls (LAN only, DOCKER_CONTROLS=true) */

const POWER_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v9"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/></svg>';

function controlButton(i) {
  const b = el('button', 'ctl-btn');
  b.type = 'button';
  b.innerHTML = POWER_SVG;
  b.title = `Start / stop / restart ${i.name}`;
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-haspopup', 'menu');
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const running = i.state === 'running' || i.state === 'restarting' || i.state === 'paused';
    const items = running
      ? [['Restart', `Restart ${i.name}`, 'restart'], ['Stop', `Stop ${i.name}`, 'stop']]
      : [['Start', `Start ${i.name}`, 'start']];
    toggleActionMenu(b, items.map(([label, sub, act]) => ({ label, sub, fn: () => containerAction(i, act) })));
  });
  return b;
}

async function containerAction(i, act) {
  if (act !== 'start' && !confirm(`${act === 'stop' ? 'Stop' : 'Restart'} ${i.name}?`)) return;
  const past = { start: 'Started', stop: 'Stopped', restart: 'Restarted' }[act];
  toast(`${act === 'start' ? 'Starting' : act === 'stop' ? 'Stopping' : 'Restarting'} ${i.name}…`);
  ctlBusy = true;
  try {
    const r = await api('POST', `api/containers/${encodeURIComponent(i.id)}/${act}`, {});
    toast(r.unchanged ? `${i.name} was already ${act === 'start' ? 'running' : 'stopped'}` : `${past} ${i.name}`);
  } catch (e) { showBanner(e.message); setTimeout(() => showBanner(''), 12000); }
  ctlBusy = false;
  await load();
}
let ctlBusy = false;

function toggleActionMenu(anchor, items) {
  const menu = $('#copy-menu');
  if (!menu.hidden && menu.anchor === anchor) { closeCopyMenu(); return; }
  closeCopyMenu();
  menu.replaceChildren();
  for (const it of items) {
    const item = el('button', 'copy-item');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.append(el('span', 'copy-label', it.label), el('span', 'copy-url', it.sub));
    item.addEventListener('click', () => { closeCopyMenu(); it.fn(); });
    menu.append(item);
  }
  menu.anchor = anchor;
  menu.hidden = false;
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  menu.style.top = `${top}px`;
  menu.querySelector('button').focus();
}
