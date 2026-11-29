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
 * The bookmark order (arranged below, in "Arrange the order"; kept on the server, so every browser and the
 * file use it): the ids in it come first, in that order, and the rest follow A to Z. The homepage itself,
 * unless placed, comes first. The bookmarks extension sorts the same way.
 */
const BM_HOME = '@home';
const bmOrder = () => (state.data && Array.isArray(state.data.bookmarkOrder) ? state.data.bookmarkOrder : []);
function bmSort(order = bmOrder()) {
  const pos = new Map(order.map((id, n) => [id, n]));
  const rank = (b) => (pos.has(b.id) ? pos.get(b.id) : b.dashboard ? -1 : Infinity);
  return (a, b) => {
    const x = rank(a), y = rank(b);
    return x === y ? a.name.localeCompare(b.name) : x - y;
  };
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

// One kind of address, grouped the way the page groups them: [[group, [{name, url}]]].
function bmCollect(which) {
  const order = (state.data && state.data.groups) || [];
  const byGroup = new Map();
  for (const i of bmItems()) {
    if (i.dashboard || (i.hidden && !bmState.hidden)) continue; // the dashboard goes on top, see bmFile
    const url = i[which];
    if (!url) continue;
    if (!byGroup.has(i.group)) byGroup.set(i.group, []);
    byGroup.get(i.group).push({ id: i.id, name: i.name, url });
  }
  const groups = [...byGroup.keys()].sort((a, b) => {
    const x = order.indexOf(a), y = order.indexOf(b);
    return (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y) || a.localeCompare(b);
  });
  const sort = bmSort();
  return groups.map((g) => [g, byGroup.get(g).sort(sort)]);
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
  const links = (list, depth) => { for (const b of list) lines.push(`${pad(depth)}<DT><A HREF="${bmEsc(b.url)}" ADD_DATE="${now}">${bmEsc(b.name)}</A>`); };
  const section = (which, depth) => {
    const dash = bmDashboard();
    const me = dash && dash[which] ? [{ id: BM_HOME, dashboard: true, name: dash.name, url: dash[which] }] : [];
    const groups = bmCollect(which);
    // With group sub-folders the homepage sits above them; without, it is placed like any other bookmark.
    if (bmState.groups) { links(me, depth); for (const [g, list] of groups) folder(g, depth, (dd) => links(list, dd)); }
    else links([...me, ...groups.flatMap(([, list]) => list)].sort(bmSort()), depth);
    return me.length + groups.reduce((n, [, list]) => n + list.length, 0);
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
 * Arrange the order: every bookmark the current choices give, in order, with a handle to drag and ↑ ↓ to
 * move (with a sub-folder for each group, moves stay inside the group, since that's where they end up).
 * Each change is saved on the server at once. Read-only views see the order without the controls.
 */
function bmOrderRows() {
  const d = state.data;
  const sort = bmSort();
  const shown = bmItems().filter((i) => (!i.hidden || bmState.hidden)
    && (bmState.which === 'both' ? (i.home || i.internet) : i[bmState.which]));
  const dash = shown.filter((i) => i.dashboard);
  const rest = shown.filter((i) => !i.dashboard);
  if (!bmState.groups) return [{ group: '', items: [...dash, ...rest].sort(sort) }];
  const order = (d && d.groups) || [];
  const names = [...new Set(rest.map((i) => i.group))].sort((a, b) => {
    const x = order.indexOf(a), y = order.indexOf(b);
    return (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y) || a.localeCompare(b);
  });
  return [...(dash.length ? [{ group: '', fixed: true, items: dash }] : []),
    ...names.map((g) => ({ group: g, items: rest.filter((i) => i.group === g).sort(sort) }))];
}

let bmDrag = null; // { block, id } while a row is being dragged

function bmOrderSave(blocks) {
  const d = state.data;
  // The new order is everything listed, top to bottom; ids placed before but not listed now (a hidden app,
  // say) keep their place after them.
  const listed = blocks.flatMap((b) => b.items.map((i) => i.id));
  const next = [...listed, ...bmOrder().filter((id) => !listed.includes(id))];
  const before = bmOrder();
  d.bookmarkOrder = next;
  bmSync();
  api('PUT', 'api/bookmarks/order', { order: next })
    .then((r) => { if (r && Array.isArray(r.order)) d.bookmarkOrder = r.order; })
    .catch((e) => { d.bookmarkOrder = before; bmSync(); toast(`Couldn't save the order: ${e.message}`); });
}

function bmOrderMove(blocks, bi, from, to, focusDir) {
  const list = blocks[bi].items;
  if (to < 0 || to >= list.length || to === from) return;
  const [it] = list.splice(from, 1);
  list.splice(to, 0, it);
  bmOrderSave(blocks);
  // Keep the keyboard on the same button of the same bookmark.
  if (focusDir) requestAnimationFrame(() => { const b = document.querySelector(`#bm-order [data-id="${CSS.escape(it.id)}"] .bm-${focusDir}`); if (b && !b.disabled) b.focus(); else { const o = document.querySelector(`#bm-order [data-id="${CSS.escape(it.id)}"] button:not(:disabled)`); if (o) o.focus(); } });
}

function bmOrderRender() {
  const d = state.data;
  const box = $('#bm-order');
  if (!box || bmDrag) return;
  const canEdit = !d.readOnly;
  const blocks = bmOrderRows();
  const placed = bmOrder().length > 0;
  $('#bm-order-note').textContent = !canEdit
    ? 'This is the order your bookmarks are in. It can be changed from your home network.'
    : `${placed ? 'Your order.' : 'A to Z (the homepage first) until you move something.'} Drag a bookmark by its handle, or use ↑ and ↓. Saved at once, and used by the download and by every browser with the extension${bmState.groups ? '; with a sub-folder for each group, bookmarks move within their group' : ''}. Apps added later go after the ones you've placed.`;
  $('#bm-order-reset').hidden = !canEdit || !placed;
  box.replaceChildren();
  blocks.forEach((block, bi) => {
    if (bmState.groups) box.append(el('li', 'bm-order-head', block.fixed ? 'Above the group folders' : block.group));
    block.items.forEach((it, n) => {
      const li = el('li', 'bm-order-row');
      li.dataset.id = it.id;
      const movable = canEdit && !block.fixed && block.items.length > 1;
      const handle = el('span', 'bm-handle', '⠿');
      handle.setAttribute('aria-hidden', 'true');
      if (!movable) handle.classList.add('off');
      const name = el('span', 'bm-order-name', it.name);
      li.append(handle, name);
      if (!bmState.groups && !it.dashboard && it.group) li.append(el('span', 'bm-order-group', it.group));
      if (it.dashboard) li.append(el('span', 'bm-order-group', 'this homepage'));
      if (movable) {
        const up = el('button', 'icon-btn bm-up', '↑'); up.type = 'button'; up.disabled = n === 0;
        up.setAttribute('aria-label', `Move ${it.name} up`);
        up.addEventListener('click', () => bmOrderMove(blocks, bi, n, n - 1, 'up'));
        const down = el('button', 'icon-btn bm-down', '↓'); down.type = 'button'; down.disabled = n === block.items.length - 1;
        down.setAttribute('aria-label', `Move ${it.name} down`);
        down.addEventListener('click', () => bmOrderMove(blocks, bi, n, n + 1, 'down'));
        li.append(up, down);
        // Drag within the block: drop on a row to land above or below it, by which half you're over.
        li.draggable = true;
        li.addEventListener('dragstart', (e) => { bmDrag = { block: bi, id: it.id }; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', it.id); });
        li.addEventListener('dragend', () => { bmDrag = null; li.classList.remove('dragging'); box.querySelectorAll('.drop-above, .drop-below').forEach((x) => x.classList.remove('drop-above', 'drop-below')); });
        li.addEventListener('dragover', (e) => {
          if (!bmDrag || bmDrag.block !== bi || bmDrag.id === it.id) return;
          e.preventDefault();
          const r = li.getBoundingClientRect();
          const below = e.clientY > r.top + r.height / 2;
          li.classList.toggle('drop-below', below); li.classList.toggle('drop-above', !below);
        });
        li.addEventListener('dragleave', () => li.classList.remove('drop-above', 'drop-below'));
        li.addEventListener('drop', (e) => {
          if (!bmDrag || bmDrag.block !== bi) return;
          e.preventDefault();
          const from = block.items.findIndex((x) => x.id === bmDrag.id);
          const r = li.getBoundingClientRect();
          let to = n + (e.clientY > r.top + r.height / 2 ? 1 : 0);
          if (from < to) to -= 1;
          bmDrag = null;
          bmOrderMove(blocks, bi, from, to);
        });
      }
      box.append(li);
    });
  });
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
  $('#bm-order-reset').addEventListener('click', () => {
    const d = state.data;
    const before = bmOrder();
    d.bookmarkOrder = [];
    bmSync();
    api('PUT', 'api/bookmarks/order', { order: [] }).then(() => toast('Back to A to Z.'))
      .catch((e) => { d.bookmarkOrder = before; bmSync(); toast(`Couldn't save the order: ${e.message}`); });
  });
  $('#bm-form').addEventListener('submit', (e) => { e.preventDefault(); bmDownload(); dlg.close(); });
}());
