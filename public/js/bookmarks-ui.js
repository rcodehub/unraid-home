'use strict';
/*
 * Browser bookmarks: a file with every app on the page, in one folder (called "Server" unless you change
 * it), that Chrome, Edge, Firefox and Safari can all import. It is the standard "Netscape bookmark file"
 * HTML format every browser exports and imports. Built here in the page from what the page already has,
 * so home-network links use the same address the tiles do.
 *
 * Opened from the Bookmarks link beside the clock, in a dialog (#bm-dialog in index.html). Works on the
 * home-network page and, signed in, on the internet view too (with the addresses that view was given).
 * Uses $ / el / resolveHost / toast / state from app.js.
 */

const BM_KEY = 'uh-bookmarks';
const bmState = { folder: 'Server', which: 'home', groups: true, hidden: false };
try { Object.assign(bmState, JSON.parse(localStorage.getItem(BM_KEY) || '{}')); } catch { /* defaults */ }
const bmSave = () => { try { localStorage.setItem(BM_KEY, JSON.stringify(bmState)); } catch { /* storage unavailable */ } };

const bmEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const bmHttp = (u) => (/^https?:\/\/[^\s]+$/i.test(u || '') ? u : '');

/*
 * The dashboard itself: this page. Its tile is normally off, but it's the bookmark you want most, so it goes
 * first, at the top of the folder (and of each sub-folder). The server sends its addresses; what this page
 * was opened on fills any gap: on the home network that is its home address, over the internet its internet one.
 */
function bmDashboard() {
  const d = state.data;
  if (!d || !d.dashboard) return null;
  const here = new URL('./', location.href).href;
  const home = d.remote ? bmHttp(d.dashboard.lanUrl || '') : (bmHttp(resolveHost(d.dashboard.url || '')) || here);
  const internet = d.remote ? here : bmHttp(d.dashboard.internet || '');
  return { id: BM_HOME, name: d.dashboard.name || d.title || 'Server Home', dashboard: true, hasRemote: !!internet, group: '', hidden: false, home, internet };
}

/*
 * The bookmark order and your own folders (arranged below, in "Folders and order"; kept on the server, so
 * every browser and the file use them). The order lists ids: bookmarks, folders ("@f...") and the homepage
 * itself; those come first, in that order. Then folders not placed yet, then the rest A to Z. The homepage,
 * unless placed, is first. The bookmarks extension does the same (layout() in extension/sync.js).
 */
const BM_HOME = '@home';
const bmOrder = () => (state.data && Array.isArray(state.data.bookmarkOrder) ? state.data.bookmarkOrder : []);
const bmFolders = () => (state.data && Array.isArray(state.data.bookmarkFolders) ? state.data.bookmarkFolders : []);
function bmSort(order = bmOrder()) {
  const pos = new Map(order.map((id, n) => [id, n]));
  const rank = (b) => (pos.has(b.id) ? pos.get(b.id) : b.dashboard ? -1 : b.items ? pos.size : Infinity);
  return (a, b) => {
    const x = rank(a), y = rank(b);
    return x === y ? a.name.localeCompare(b.name) : x - y;
  };
}

/*
 * Bookmarks in their folders: a list of bookmarks and folders { id, name, items, group }. An app in one of your
 * folders goes there instead of in its group's; your folder with a group's name holds both (group is set).
 * empties: include your folders that hold nothing (for arranging them).
 */
function bmLayout(items, empties) {
  const sort = bmSort();
  const dash = items.filter((i) => i.dashboard);
  const folderOf = new Map(bmFolders().flatMap((f) => f.items.map((id) => [id, f.id])));
  const apps = items.filter((i) => !i.dashboard);
  const own = bmFolders().map((f) => ({ id: f.id, name: f.name, group: '', items: apps.filter((i) => folderOf.get(i.id) === f.id) }));
  const rest = apps.filter((i) => !folderOf.has(i.id));
  const filled = () => own.filter((f) => empties || f.items.length).map((f) => ({ ...f, items: f.items.sort(sort) }));
  if (!bmState.groups) return [...dash, ...rest, ...filled()].sort(sort);
  const order = (state.data && state.data.groups) || [];
  const groups = [];
  for (const g of [...new Set(rest.map((i) => i.group))].sort((a, b) => {
    const x = order.indexOf(a), y = order.indexOf(b);
    return (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y) || a.localeCompare(b);
  })) {
    const list = rest.filter((i) => i.group === g);
    const same = own.find((f) => f.name.toLowerCase() === g.toLowerCase());
    if (same) { same.items.push(...list); same.group = g; } else groups.push({ id: '', name: g, group: g, items: list.sort(sort) });
  }
  return [...dash, ...filled().sort(sort), ...groups];
}

// Every app and link with its home-network and internet address (either may be blank).
function bmItems() {
  const d = state.data;
  if (!d) return [];
  const all = [...d.apps, ...d.links];
  const dash = bmDashboard();
  return (dash ? [dash] : []).concat(all.map((i) => ({
    id: i.id,
    name: i.name || i.id,
    hasRemote: d.remote ? !!i.url : !!i.remoteUrl, // has an internet address at all, working or not
    group: i.group || 'Apps',
    hidden: !!i.hidden,
    // On the home network the page knows the tile address and whether the internet one really works.
    // Over the internet it was given the internet address as url, and (signed in) the LAN one as lanUrl.
    home: bmHttp(d.remote ? (i.lanUrl || '') : resolveHost(i.url || '')),
    internet: i.internet ? bmHttp(d.remote ? i.url : i.remoteUrl) : '',
  })));
}

function bmFile() {
  const now = Math.floor(Date.now() / 1000);
  const lines = [];
  const pad = (n) => '    '.repeat(n);
  const folder = (name, depth, body) => {
    lines.push(`${pad(depth)}<DT><H3 ADD_DATE="${now}" LAST_MODIFIED="${now}">${bmEsc(name)}</H3>`, `${pad(depth)}<DL><p>`);
    body(depth + 1);
    lines.push(`${pad(depth)}</DL><p>`);
  };
  const section = (which, depth) => {
    let n = 0;
    const put = (list, dd) => {
      for (const b of list) {
        if (b.items) folder(b.name, dd, (deeper) => put(b.items, deeper));
        else { lines.push(`${pad(dd)}<DT><A HREF="${bmEsc(b[which])}" ADD_DATE="${now}">${bmEsc(b.name)}</A>`); n += 1; }
      }
    };
    put(bmLayout(bmItems().filter((i) => i[which] && (!i.hidden || bmState.hidden))), depth);
    return n;
  };
  let count = 0;
  const name = (bmState.folder || '').trim() || 'Server';
  lines.push('<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<!-- This is an automatically generated file.', '     It will be read and overwritten.', '     DO NOT EDIT! -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>');
  folder(name, 1, (depth) => {
    if (bmState.which === 'both') {
      folder('Home network', depth, (dd) => { count += section('home', dd); });
      folder('Internet', depth, (dd) => { count += section('internet', dd); });
    } else count += section(bmState.which, depth);
  });
  lines.push('</DL><p>');
  return { text: `${lines.join('\n')}\n`, count };
}

// How many links each choice would give, with the current hidden-apps choice.
function bmCounts() {
  const items = bmItems().filter((i) => !i.hidden || bmState.hidden);
  const home = items.filter((i) => i.home).length;
  const internet = items.filter((i) => i.internet).length;
  return { home, internet, both: home + internet };
}

// Which kinds of address this page has at all (hidden apps included), for showing the link.
function bmAvailable() {
  const items = bmItems();
  return { home: items.some((i) => i.home), internet: items.some((i) => i.internet) };
}

// The link beside the clock: shown whenever there is anything to bookmark.
function bmHeader(d) {
  const has = bmAvailable();
  $('#bm-open').hidden = !(has.home || has.internet);
  if ($('#bm-dialog').open) bmSync();
}

// Fill the dialog from the current choices and data.
function bmSync() {
  const d = state.data;
  const n = bmCounts();

  const folderBox = $('#bm-folder');
  if (document.activeElement !== folderBox) folderBox.value = bmState.folder;
  const which = $('#bm-which');
  which.replaceChildren();
  // Every choice stays selectable and says how many links it gives; a 0 is explained below, not greyed out.
  for (const [v, t] of [['home', `Home-network addresses (${n.home})`], ['internet', `Internet addresses (${n.internet})`], ['both', `Both, in two sub-folders (${n.home} + ${n.internet})`]]) {
    const o = el('option', null, t); o.value = v;
    which.append(o);
  }
  which.value = bmState.which;
  $('#bm-groups').checked = !!bmState.groups;
  $('#bm-hidden').checked = !!bmState.hidden;
  $('#bm-hidden-row').hidden = !!d.remote; // hidden apps are never sent over the internet anyway

  const notes = $('#bm-notes');
  notes.replaceChildren();
  if (bmState.which !== 'home') {
    const items = bmItems().filter((i) => !i.hidden || bmState.hidden);
    const left = items.filter((i) => i.hasRemote && !i.internet).map((i) => i.name);
    if (!items.some((i) => i.hasRemote)) {
      notes.append(el('p', 'bm-warn', d.remote
        ? 'No app has an internet address yet.'
        : 'No app has an internet address yet. Set your main domain in Settings → Reaching apps from the internet (each app then gets https://<name>.<domain>), or give an app its own Remote URL in Edit mode.'));
    } else if (left.length) {
      notes.append(el('p', n.internet ? 'hint' : 'bm-warn', `Left out because Nginx Proxy Manager has no proxy host for their internet address: ${left.join(', ')}. Create them on the Proxies page to include them.`));
    }
    if (n.internet) notes.append(el('p', 'hint', 'Internet addresses are only included for apps that are really reachable from the internet (with Nginx Proxy Manager, ones that have a proxy host).'));
  }
  if (bmState.which !== 'internet' && !n.home) notes.append(el('p', 'bm-warn', 'No home-network addresses are known here.'));
  if (bmState.which !== 'internet') {
    const host = d.remote ? 'your server\'s home-network address' : (d.hostIp || location.hostname);
    notes.append(el('p', 'hint', `Home-network links use ${host}, the same as the tiles, so they only work while you are at home.`));
  }
  const count = n[bmState.which] || 0;
  const go = $('#bm-go');
  // The browser extension that keeps the folder up to date (home network only; it only works there).
  const ext = !!d.extension && !d.remote;
  $('#bm-ext').hidden = !ext;
  $('#bm-ext-how').hidden = !ext;
  if (ext) {
    $('#bm-ext-addr').textContent = location.origin;
    // The download for this browser first and highlighted; the other stays available.
    const firefox = /firefox|librewolf|waterfox/i.test(navigator.userAgent);
    const mine = $(firefox ? '#bm-ext-firefox' : '#bm-ext-chrome');
    const other = $(firefox ? '#bm-ext-chrome' : '#bm-ext-firefox');
    mine.classList.add('primary'); other.classList.remove('primary');
    mine.parentNode.prepend(mine);
    // Installs that synced lately with an older version, and how to update each kind.
    const old = d.extensionUpdates || [];
    const note = $('#bm-ext-update');
    note.hidden = !old.length;
    if (old.length) {
      const kinds = new Set(old.map((e) => e.browser));
      note.textContent = [
        `Version ${d.extensionVersion} is here, and ${old.map((e) => `${e.browser === 'firefox' ? 'Firefox' : 'Chrome / Edge'} on ${e.ip} has ${e.version}`).join(', ')}.`,
        kinds.has('firefox') ? 'Firefox updates it by itself within a day, or click Firefox to update now.' : '',
        kinds.has('chrome') ? 'For Chrome / Edge, download it, unzip it over the old folder, then press the extension\'s reload button in chrome://extensions (settings are kept).' : '',
      ].filter(Boolean).join(' ');
    }
  }
  bmOrderRender();
  go.textContent = `Download bookmarks (${count})`;
  go.disabled = !count;
  go.title = count ? '' : 'Nothing to bookmark with this choice (see the note above)';
}

/*
 * Folders and order: every bookmark the current choices give, in its folder and in order. Drag a bookmark by
 * its handle, onto a folder to put it in; or use the buttons: ↑ ↓ to move, and the folder menu. Your folders
 * are made and edited in the small form above the list. Each change is saved on the server at once. Views that
 * can't make changes see the list without the controls.
 */
function bmTree() {
  return bmLayout(bmItems().filter((i) => (!i.hidden || bmState.hidden)
    && (bmState.which === 'both' ? (i.home || i.internet) : i[bmState.which])), true);
}

// Save an arrangement: the folders, and the order as everything in `tree`, top to bottom. Ids placed before but
// not listed now (a hidden app, say) keep their place after them.
function bmPut(folders, order, done) {
  const d = state.data;
  const before = [bmOrder(), bmFolders()];
  d.bookmarkOrder = order; d.bookmarkFolders = folders;
  bmSync();
  return api('PUT', 'api/bookmarks/order', { order, folders })
    .then((r) => { if (r && Array.isArray(r.order)) { d.bookmarkOrder = r.order; d.bookmarkFolders = r.folders; } if (done) toast(done); return true; })
    .catch((e) => { [d.bookmarkOrder, d.bookmarkFolders] = before; bmSync(); toast(`Couldn't save: ${e.message}`); return false; });
}
function bmOrderSave(tree, folders = bmFolders()) {
  const listed = tree.flatMap((x) => (x.items ? [...(x.id ? [x.id] : []), ...x.items.map((i) => i.id)] : [x.id]));
  return bmPut(folders, [...listed, ...bmOrder().filter((id) => !listed.includes(id))]);
}

// Bookmarks in or out of a folder: `to` is one of your folders' ids, or '' for none.
const bmAssign = (ids, to, folders = bmFolders()) => folders.map((f) => {
  const items = f.items.filter((id) => !ids.includes(id));
  return { ...f, items: f.id === to ? [...items, ...ids] : items };
});

// Put a bookmark into a list (the top one, or a folder's) at a place, and save.
function bmPlace(tree, item, target, at) {
  const from = tree.includes(item) ? tree : tree.find((x) => x.items && x.items.includes(item)).items;
  const list = target ? target.items : tree;
  const was = from.indexOf(item);
  from.splice(was, 1);
  list.splice(from === list && was < at ? at - 1 : at, 0, item);
  if (from === list) return bmOrderSave(tree);
  return bmOrderSave(tree, bmAssign([item.id], target ? target.id : ''));
}
// Which lists a bookmark may go in: your folders, and where it lives without one.
const bmFits = (item, target) => (target ? !!target.id || target.group === item.group : !bmState.groups);

function bmFocus(id, sel) {
  requestAnimationFrame(() => {
    const row = document.querySelector(`#bm-order [data-id="${CSS.escape(id)}"]`);
    const b = row && (row.querySelector(`${sel}:not(:disabled)`) || row.querySelector('button:not(:disabled), select'));
    if (b) b.focus();
  });
}

let bmDrag = null; // the bookmark or folder being dragged

function bmOrderRender() {
  const d = state.data;
  const box = $('#bm-order');
  // Leave the list alone mid-drag and while a folder menu in it is open.
  if (!box || bmDrag || (document.activeElement && document.activeElement.tagName === 'SELECT' && box.contains(document.activeElement))) return;
  const canEdit = !d.readOnly;
  const tree = bmTree();
  const placed = bmOrder().length > 0;
  $('#bm-order-note').textContent = !canEdit
    ? 'This is how your bookmarks are arranged. It can be changed from your home network.'
    : `Make folders of your own, such as Media, and choose what goes in them. Drag by the handle to move something, or onto a folder to put it in. Saved at once, and used by the download and by every browser with the extension.${placed ? '' : ' Bookmarks are A to Z until you move one.'}`;
  $('#bm-order-reset').hidden = !canEdit || !placed;
  $('#bm-new-folder').hidden = !canEdit || !$('#bm-folder-form').hidden;
  if (!canEdit) bmFolderClose();
  box.replaceChildren();

  // ↑ and ↓ within `list`, between the places first and last.
  const arrows = (list, x, first, last) => ['up', 'down'].map((dir) => {
    const n = list.indexOf(x), to = dir === 'up' ? n - 1 : n + 1;
    const b = el('button', `icon-btn bm-${dir}`, dir === 'up' ? '↑' : '↓'); b.type = 'button';
    b.disabled = to < first || to > last;
    b.setAttribute('aria-label', `Move ${x.name} ${dir}`);
    b.addEventListener('click', () => { list.splice(n, 1); list.splice(to, 0, x); bmOrderSave(tree); bmFocus(x.id, `.bm-${dir}`); });
    return b;
  });
  const clear = () => box.querySelectorAll('.drop-above, .drop-below, .drop-in').forEach((r) => r.classList.remove('drop-above', 'drop-below', 'drop-in'));
  const draggable = (li, x) => {
    li.draggable = true;
    li.addEventListener('dragstart', (e) => { bmDrag = x; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', x.name); });
    li.addEventListener('dragend', () => { bmDrag = null; li.classList.remove('dragging'); clear(); bmOrderRender(); });
  };
  // where(e): what dropping here would do, { cls, go }, or null.
  const droppable = (li, where) => {
    li.addEventListener('dragover', (e) => { const w = bmDrag && where(e); clear(); if (!w) return; e.preventDefault(); li.classList.add(w.cls); });
    li.addEventListener('dragleave', clear);
    li.addEventListener('drop', (e) => { const w = bmDrag && where(e); if (!w) return; e.preventDefault(); bmDrag = null; w.go(); });
  };
  const lowerHalf = (li, e) => { const r = li.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  const beside = (li, list, x, e) => ({ cls: lowerHalf(li, e) ? 'drop-below' : 'drop-above', at: list.indexOf(x) + (lowerHalf(li, e) ? 1 : 0) });
  const moveFolder = (to) => { const f = bmDrag, was = tree.indexOf(f); return () => { tree.splice(was, 1); tree.splice(was < to ? to - 1 : to, 0, f); bmOrderSave(tree); }; };

  // With group sub-folders only your own folders can be moved about at the top: the homepage stays first and
  // the groups follow the page.
  const freeTop = tree.filter((x) => !bmState.groups || (x.items && x.id));
  const [firstTop, lastTop] = freeTop.length ? [tree.indexOf(freeTop[0]), tree.indexOf(freeTop[freeTop.length - 1])] : [0, -1];

  const bookmarkRow = (it, folder) => {
    const list = folder ? folder.items : tree;
    const li = el('li', `bm-order-row${folder ? ' in-folder' : ''}`);
    li.dataset.id = it.id;
    const fixed = !folder && bmState.groups; // the homepage, above the folders
    const movable = canEdit && !fixed;
    const handle = el('span', 'bm-handle', '⠿'); handle.setAttribute('aria-hidden', 'true');
    if (!movable) handle.classList.add('off');
    li.append(handle, el('span', 'bm-order-name', it.name));
    if (it.dashboard) li.append(el('span', 'bm-order-group', 'this homepage'));
    else if (!folder && it.group) li.append(el('span', 'bm-order-group', it.group));
    if (!movable) return li;
    if (!it.dashboard && bmFolders().length) {
      const sel = el('select', 'bm-in');
      sel.setAttribute('aria-label', `Folder for ${it.name}`);
      sel.title = `Folder for ${it.name}`;
      const none = el('option', null, bmState.groups ? `${it.group} (its group)` : 'No folder'); none.value = '';
      sel.append(none, ...bmFolders().map((f) => { const o = el('option', null, f.name); o.value = f.id; return o; }));
      const mine = bmFolders().find((f) => f.items.includes(it.id));
      sel.value = mine ? mine.id : '';
      sel.addEventListener('change', () => { const to = sel.value; sel.blur(); bmPut(bmAssign([it.id], to), bmOrder()); bmFocus(it.id, '.bm-in'); });
      li.append(sel);
    }
    li.append(...arrows(list, it, 0, list.length - 1));
    draggable(li, it);
    droppable(li, (e) => {
      if (bmDrag === it) return null;
      const w = beside(li, list, it, e);
      if (bmDrag.items) return folder ? null : { cls: w.cls, go: moveFolder(w.at) };
      if (bmDrag.dashboard && folder) return null;
      const item = bmDrag;
      return bmFits(item, folder) ? { cls: w.cls, go: () => bmPlace(tree, item, folder, w.at) } : null;
    });
    return li;
  };

  const folderRow = (f) => {
    const li = el('li', `bm-order-row bm-folder-row${f.id ? '' : ' of-page'}`);
    if (f.id) li.dataset.id = f.id;
    const handle = el('span', 'bm-handle', '⠿'); handle.setAttribute('aria-hidden', 'true');
    if (!canEdit || !f.id) handle.classList.add('off');
    const name = el('span', 'bm-order-name', f.name);
    li.append(handle, el('span', 'bm-folder-icon'), name, el('span', 'bm-order-group', f.id ? String(f.items.length || 'empty') : 'group on the page'));
    if (!canEdit) return li;
    if (f.id) {
      const edit = el('button', 'btn small bm-edit', 'Edit'); edit.type = 'button';
      edit.setAttribute('aria-label', `Edit the folder ${f.name}`);
      edit.addEventListener('click', () => bmFolderOpen(f.id));
      li.append(edit, ...arrows(tree, f, firstTop, lastTop));
      draggable(li, f);
    }
    droppable(li, (e) => {
      if (bmDrag === f) return null;
      if (bmDrag.items) { if (!f.id) return null; const w = beside(li, tree, f, e); return { cls: w.cls, go: moveFolder(w.at) }; }
      const item = bmDrag;
      if (item.dashboard || !bmFits(item, f) || f.items.includes(item)) return null;
      return { cls: 'drop-in', go: () => bmPlace(tree, item, f, f.items.length) };
    });
    return li;
  };

  for (const x of tree) {
    if (!x.items) { box.append(bookmarkRow(x, null)); continue; } // eslint-disable-line no-continue
    box.append(folderRow(x), ...x.items.map((it) => bookmarkRow(it, x)));
  }
}

/* The form for a new folder, or for changing one: its name, and what's in it. */
let bmEditing = null; // the id of the folder being changed; '' for a new one; null when closed

function bmFolderOpen(id) {
  const f = bmFolders().find((x) => x.id === id);
  bmEditing = f ? id : '';
  $('#bm-folder-title').textContent = f ? `Edit “${f.name}”` : 'New folder';
  $('#bm-folder-name').value = f ? f.name : '';
  $('#bm-folder-error').hidden = true;
  $('#bm-folder-delete').hidden = !f;
  const list = $('#bm-folder-items');
  // Everything there is, hidden apps and apps with no address of the chosen kind included: a folder keeps them.
  const all = bmItems().filter((i) => !i.dashboard).sort((a, b) => a.name.localeCompare(b.name));
  list.replaceChildren(...all.map((i) => {
    const other = bmFolders().find((x) => x.id !== id && x.items.includes(i.id));
    const row = el('label', 'bm-pick');
    const cb = el('input'); cb.type = 'checkbox'; cb.value = i.id; cb.checked = !!f && f.items.includes(i.id);
    row.append(cb, el('span', 'bm-order-name', i.name), el('span', 'bm-order-group', other ? `in ${other.name}` : i.hidden ? `${i.group}, hidden` : i.group));
    return row;
  }));
  $('#bm-folder-form').hidden = false;
  $('#bm-new-folder').hidden = true;
  $('#bm-folder-name').focus();
  $('#bm-folder-form').scrollIntoView({ block: 'nearest' });
}
function bmFolderClose() { bmEditing = null; $('#bm-folder-form').hidden = true; }

async function bmFolderSave() {
  const name = $('#bm-folder-name').value.replace(/\s+/g, ' ').trim();
  const bad = (m) => { const p = $('#bm-folder-error'); p.textContent = m; p.hidden = false; $('#bm-folder-name').focus(); };
  if (!name) return bad('Give the folder a name.');
  const id = bmEditing || `@f${Math.random().toString(36).slice(2, 10) || '0'}`;
  if (bmFolders().some((f) => f.id !== id && f.name.toLowerCase() === name.toLowerCase())) return bad(`You already have a folder called “${name}”.`);
  const picked = [...document.querySelectorAll('#bm-folder-items input:checked')].map((c) => c.value);
  const isNew = !bmEditing;
  const mine = bmFolders().find((f) => f.id === id) || { id, name, items: [] };
  const shown = new Set([...document.querySelectorAll('#bm-folder-items input')].map((c) => c.value));
  // Apps that aren't on the server right now can't be ticked or unticked, so they stay.
  const items = [...mine.items.filter((x) => !shown.has(x)), ...picked];
  const others = bmAssign(picked, '');
  const folders = isNew ? [...others, { id, name, items }] : others.map((f) => (f.id === id ? { id, name, items } : f));
  if (await bmPut(folders, bmOrder(), isNew ? `Folder “${name}” made.` : `Folder “${name}” saved.`)) { bmFolderClose(); bmSync(); bmFocus(id, '.bm-edit'); }
  return undefined;
}
async function bmFolderDelete() {
  const f = bmFolders().find((x) => x.id === bmEditing);
  if (!f || !confirm(`Delete the folder “${f.name}”? Its bookmarks stay, outside the folder.`)) return;
  if (await bmPut(bmFolders().filter((x) => x !== f), bmOrder().filter((id) => id !== f.id), `Folder “${f.name}” deleted.`)) { bmFolderClose(); bmSync(); $('#bm-new-folder').focus(); }
}

function bmDownload() {
  const { text, count } = bmFile();
  if (!count) { toast('Nothing to bookmark with these choices.'); return; }
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/html;charset=utf-8' }));
  a.download = `${((bmState.folder || '').trim() || 'Server').replace(/[^\w-]+/g, '_')}-bookmarks.html`;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast(`Saved ${count} bookmark${count === 1 ? '' : 's'}. Import the file in your browser (How to import it, in the Bookmarks window).`);
}

(function bmInit() {
  const dlg = $('#bm-dialog');
  $('#bm-open').addEventListener('click', () => {
    bmSync();
    dlg.showModal();
    $('#bm-folder').focus();
  });
  $('#bm-close').addEventListener('click', () => dlg.close());
  // Typing the folder name changes nothing else, so nothing is redrawn and the cursor stays put.
  $('#bm-folder').addEventListener('input', (e) => { bmState.folder = e.target.value; bmSave(); });
  $('#bm-which').addEventListener('change', (e) => { bmState.which = e.target.value; bmSave(); bmSync(); });
  $('#bm-groups').addEventListener('change', (e) => { bmState.groups = e.target.checked; bmSave(); bmSync(); });
  $('#bm-hidden').addEventListener('change', (e) => { bmState.hidden = e.target.checked; bmSave(); bmSync(); });
  $('#bm-order-reset').addEventListener('click', () => bmPut(bmFolders(), [], 'Back to A to Z. Your folders are kept.'));
  $('#bm-new-folder').addEventListener('click', () => bmFolderOpen(''));
  $('#bm-folder-save').addEventListener('click', bmFolderSave);
  $('#bm-folder-cancel').addEventListener('click', () => { const id = bmEditing; bmFolderClose(); bmSync(); if (id) bmFocus(id, '.bm-edit'); else $('#bm-new-folder').focus(); });
  $('#bm-folder-delete').addEventListener('click', bmFolderDelete);
  // Enter in here saves the folder; without this it would press the window's Download button.
  $('#bm-folder-form').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); bmFolderSave(); } });
  dlg.addEventListener('close', bmFolderClose);
  $('#bm-form').addEventListener('submit', (e) => { e.preventDefault(); bmDownload(); dlg.close(); });
}());
