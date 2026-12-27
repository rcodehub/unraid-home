'use strict';
/*
 * Unraid Home Bookmarks: the sync itself. Shared by the background worker, the popup and the settings page.
 *
 * Reads the list of apps from your homepage (GET <homepage>/api/bookmarks, which the homepage only answers on
 * your home network) and makes one bookmarks folder match it: adds what is new, renames and re-points what
 * changed, moves things into order and removes what is gone. It only ever touches that one folder.
 *
 * Firefox: its Manifest V3 extensions upgrade every http:// request to https:// unless told otherwise, which
 * breaks a homepage on a plain http:// home-network address. manifest.firefox.json turns that off with its own
 * content_security_policy (the same as Firefox's default, minus upgrade-insecure-requests).
 *
 * Safety:
 *   - If the homepage can't be reached (you're away from home, the server is off) nothing changes.
 *   - If the homepage lists no apps at all, nothing changes either, so a hiccup never empties the folder.
 *   - Order and folders: normally those arranged in the homepage's Bookmarks window (see layout() and
 *     reconcile()). The folder then belongs to the sync: anything you add inside it yourself is removed.
 *   - With "Keep the order and folders I arrange in this browser", whatever you arrange here (see arrange()):
 *     bookmarks stay in the folders you drag them into, and folders and bookmarks of your own are left alone.
 */

const api = globalThis.browser || globalThis.chrome;

const DEFAULTS = {
  url: '',            // the homepage, e.g. http://192.168.5.105:8484
  folder: 'Server',   // the folder's name
  place: 'bar',       // 'bar' (bookmarks bar / toolbar) or 'other' (Other bookmarks)
  which: 'home',      // 'home', 'internet' or 'both'
  groups: true,       // a sub-folder for each group on the page
  hidden: false,      // include apps hidden on the page
  keepOrder: false,   // keep the order and folders you arrange in this browser (only add, rename and remove; new ones go last)
  minutes: 15,        // how often to sync
};

async function getSettings() {
  const s = await api.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...s };
}

// "192.168.5.105:8484" -> "http://192.168.5.105:8484". Returns '' when it isn't a usable address.
function cleanUrl(raw) {
  let v = String(raw || '').trim();
  if (!v) return '';
  if (!/^https?:\/\//i.test(v)) v = `http://${v}`;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && u.hostname ? `${u.origin}${u.pathname.replace(/\/+$/, '')}` : '';
  } catch { return ''; }
}
// The permission asked for: the homepage's host, any port. Firefox's match patterns can't name a port (and
// Chrome treats a port-less pattern as every port), so this is the narrowest one both understand.
const originPattern = (url) => { const u = new URL(url); return `${u.protocol}//${u.hostname}/*`; };

// Which browser this is, and this extension's version: sent along when syncing, so the homepage can say
// which installs are out of date.
const BROWSER = api.runtime.getURL('').startsWith('moz-extension:') ? 'firefox' : 'chrome';
const MY_VERSION = api.runtime.getManifest().version;

// 1.2.0 vs 1.10.0, number by number: < 0, 0 or > 0.
function compareVersions(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}

class SyncError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; } // kind: 'away' | 'setup' | 'error'
}

async function fetchList(s) {
  const base = cleanUrl(s.url);
  if (!base) throw new SyncError('Set your homepage\'s address in Settings first.', 'setup');
  if (!(await api.permissions.contains({ origins: [originPattern(base)] }))) {
    throw new SyncError('Allow the extension to reach your homepage: open Settings and press Save.', 'setup');
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  let r;
  try {
    r = await fetch(`${base}/api/bookmarks?ext=${encodeURIComponent(MY_VERSION)}&browser=${BROWSER}`, { credentials: 'include', cache: 'no-store', signal: ctl.signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    const why = e && e.name === 'AbortError' ? 'it didn\'t answer within 10 seconds' : 'no connection';
    throw new SyncError(`Couldn't reach your homepage at ${base} (${why}). Away from home, or is the server off? Nothing was changed.`, 'away');
  } finally {
    clearTimeout(timer);
  }
  let j = null;
  try { j = await r.json(); } catch { /* not JSON */ }
  if (r.status === 401) throw new SyncError('Your homepage asks for a login on the home network. Sign in to it in this browser, then sync again.', 'setup');
  if (r.status === 403) throw new SyncError((j && j.error) || 'Your homepage only answers this on the home network.', 'away');
  if (r.status === 404) throw new SyncError('Your homepage doesn\'t have bookmark sync yet. Update the container (version 1.12.0 or later).', 'setup');
  if (!r.ok || !j || !Array.isArray(j.items)) throw new SyncError(`Your homepage answered with an error (${r.status}). Nothing was changed.`, 'error');
  return j;
}

// The way the browser stores an address (https://x.example.com -> https://x.example.com/), so a sync
// compares like with like and doesn't rewrite every bookmark each time.
function href(u) { try { return new URL(u).href; } catch { return ''; } }

/*
 * The order the homepage gives (data.order: ids, "@home" for the homepage itself, "@f..." for one of your own
 * folders; arranged in its Bookmarks window): those come first, in that order. Then folders not placed yet,
 * then the rest A to Z. The homepage itself, unless placed, is first. Homepages before 1.17 send no order:
 * then it's the homepage, then A to Z. The page sorts the same way (bmSort in public/js/bookmarks-ui.js).
 */
function bookmarkSort(order) {
  const pos = new Map((Array.isArray(order) ? order : []).map((id, n) => [String(id), n]));
  const rank = (b) => (pos.has(b.id) ? pos.get(b.id) : b.dashboard ? -1 : b.children ? pos.size : Infinity);
  return (a, b) => {
    const x = rank(a), y = rank(b);
    return x === y ? a.title.localeCompare(b.title) : x - y;
  };
}

/*
 * The folder's contents as they should be: bookmarks { key, title, url } and folders { key, title, children }.
 * The keys say which app or folder it is whatever it's called: "home:plex", "/@fm3dia", "home/g:Media".
 * An app you put in a folder of your own (data.folders, homepage 1.22 and later) goes there instead of in its
 * group's; a folder with the same name as a group holds both. Empty folders are left out.
 */
function layout(data, s) {
  const groupOrder = Array.isArray(data.groups) ? data.groups : [];
  const sort = bookmarkSort(data.order);
  const own = (Array.isArray(data.folders) ? data.folders : []).filter((f) => f && f.id && f.name && Array.isArray(f.items));
  const folderOf = new Map(own.flatMap((f) => f.items.map((id) => [String(id), f.id])));
  // The homepage itself: with group sub-folders it sits above them; without, it is placed like any bookmark.
  const dash = data.items.find((i) => i.dashboard);
  const items = data.items.filter((i) => !i.dashboard && (s.hidden || !i.hidden));
  const section = (which, at) => {
    const mark = (id, title, url, more) => ({ id, key: `${which}:${id || title}`, title, url, ...more });
    const top = dash && /^https?:/.test(href(dash[which])) ? [mark(String(dash.id || '@home'), String(dash.name), href(dash[which]), { dashboard: true })] : [];
    const list = items.map((i) => mark(String(i.id || ''), String(i.name), href(i[which]), { group: String(i.group || 'Apps'), folder: folderOf.get(String(i.id)) })).filter((b) => /^https?:/.test(b.url));
    const folders = own.map((f) => ({ id: f.id, key: `${at}/${f.id}`, title: String(f.name), children: list.filter((b) => b.folder === f.id) }));
    const rest = list.filter((b) => !b.folder);
    const filled = () => folders.filter((f) => f.children.length).map((f) => ({ ...f, children: f.children.sort(sort) }));
    if (!s.groups) return [...top, ...rest, ...filled()].sort(sort);
    const groups = [];
    for (const g of [...new Set(rest.map((b) => b.group))].sort((a, b) => {
      const x = groupOrder.indexOf(a), y = groupOrder.indexOf(b);
      return (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y) || a.localeCompare(b);
    })) {
      const inIt = rest.filter((b) => b.group === g);
      const same = folders.find((f) => f.title.toLowerCase() === g.toLowerCase());
      if (same) same.children.push(...inIt);
      else groups.push({ key: `${at}/g:${g}`, title: g, children: inIt.sort(sort) });
    }
    return [...top, ...filled().sort(sort), ...groups];
  };
  if (s.which === 'both') {
    return [{ key: 'home', title: 'Home network', children: section('home', 'home') }, { key: 'internet', title: 'Internet', children: section('internet', 'internet') }].filter((f) => f.children.length);
  }
  return section(s.which === 'internet' ? 'internet' : 'home', '');
}
// The same without the keys: just what goes in the browser.
const bare = (list) => list.map((x) => (x.children ? { title: x.title, children: bare(x.children) } : { title: x.title, url: x.url }));
const wanted = (data, s) => bare(layout(data, s));
const countLinks = (list) => list.reduce((n, x) => n + (x.children ? countLinks(x.children) : 1), 0);

const isFolder = (n) => (n.type ? n.type === 'folder' : !n.url);

// Bookmarks bar / Other bookmarks, in Chrome, Edge, Brave and Firefox.
async function placeId(place) {
  const [root] = await api.bookmarks.getTree();
  const kids = root.children || [];
  const bar = kids.find((c) => c.id === '1' || c.id === 'toolbar_____') || kids[0];
  const other = kids.find((c) => c.id === '2' || c.id === 'unfiled_____') || kids[1] || bar;
  return (place === 'other' ? other : bar).id;
}

// The folder this extension keeps: the one it made before, or one of that name already there, or a new one.
async function rootFolder(s) {
  const parentId = await placeId(s.place);
  const name = String(s.folder || '').trim() || 'Server';
  const { rootId } = await api.storage.local.get('rootId');
  if (rootId) {
    try {
      const [n] = await api.bookmarks.get(rootId);
      if (n && isFolder(n)) {
        if (n.title !== name) await api.bookmarks.update(n.id, { title: name });
        if (n.parentId !== parentId) await api.bookmarks.move(n.id, { parentId });
        return n.id;
      }
    } catch { /* it was deleted */ }
  }
  // With browser sync on, the folder may already have arrived from another computer: use it, don't add a second.
  const same = (await api.bookmarks.getChildren(parentId)).find((n) => isFolder(n) && n.title === name);
  const id = same ? same.id : (await api.bookmarks.create({ parentId, title: name })).id;
  await api.storage.local.set({ rootId: id });
  return id;
}

/*
 * Make one folder's children match `want` exactly, touching as little as possible (so browser sync has little
 * to do).
 */
async function reconcile(parentId, want, st) {
  const have = await api.bookmarks.getChildren(parentId);
  const order = have.map((n) => n.id);
  const used = new Set();
  for (let i = 0; i < want.length; i += 1) {
    const w = want[i];
    const folder = !!w.children;
    const free = (n) => !used.has(n.id) && isFolder(n) === folder;
    let m = have.find((n) => free(n) && n.title === w.title && (folder || n.url === w.url));
    if (!m && !folder) m = have.find((n) => free(n) && (n.url === w.url || n.title === w.title)); // renamed or moved
    if (m) {
      used.add(m.id);
      if (!folder && (m.title !== w.title || m.url !== w.url)) { await api.bookmarks.update(m.id, { title: w.title, url: w.url }); st.updated += 1; }
      const pos = order.indexOf(m.id);
      if (pos !== i) {
        await api.bookmarks.move(m.id, { parentId, index: i });
        order.splice(pos, 1); order.splice(i, 0, m.id);
        if (!folder) st.moved += 1;
      }
      if (folder) await reconcile(m.id, w.children, st);
    } else {
      const n = await api.bookmarks.create({ parentId, index: i, title: w.title, ...(folder ? {} : { url: w.url }) });
      order.splice(i, 0, n.id);
      used.add(n.id);
      if (!folder) st.added += 1;
      if (folder) await reconcile(n.id, w.children, st);
    }
  }
  for (const n of have) {
    if (used.has(n.id)) continue; // eslint-disable-line no-continue
    if (isFolder(n)) {
      const [t] = await api.bookmarks.getSubTree(n.id);
      st.removed += countLinks((t.children || []).map(function plain(x) { return x.children ? { children: x.children.map(plain) } : {}; }));
      await api.bookmarks.removeTree(n.id);
    } else {
      await api.bookmarks.remove(n.id);
      st.removed += 1;
    }
  }
}

/*
 * Keeping your own arrangement. `want` (from layout()) only says which bookmarks there should be and which
 * folder a new one starts in; where they are now is up to you, anywhere under the root folder.
 *
 * To tell your changes from the homepage's, each sync remembers what it knows (storage "arranged"):
 *   items   key -> { id: the bookmark, at: the folder key it belonged in, in: the folder it was found in }
 *   folders key -> { id: the folder made for it, title }
 * So a bookmark you dragged elsewhere stays there; one still where the sync put it follows the page when its
 * group changes; one that goes missing for a while comes back to the folder you had it in. Bookmarks and
 * folders the sync didn't make are yours: never changed, never removed. A folder it did make goes once empty.
 *
 * `was` is what the last sync remembered (null: nothing yet, so bookmarks are recognised by address). Returns
 * what to remember now.
 */
async function arrange(rootId, want, st, was) {
  const old = was && was.root === rootId ? was : { items: {}, folders: {} };
  const now = { root: rootId, items: {}, folders: {} };
  const nodes = new Map();
  const [tree] = await api.bookmarks.getSubTree(rootId);
  (function walk(n, parentId) {
    nodes.set(n.id, { id: n.id, title: n.title, url: n.url, parentId, folder: isFolder(n) });
    for (const c of n.children || []) walk(c, n.id);
  }(tree, null));
  const isDir = (id) => nodes.has(id) && nodes.get(id).folder;

  // Every bookmark wanted, with the folder it belongs in; and every folder, with the one above it.
  const links = [], dirs = new Map();
  (function flat(list, at) {
    for (const w of list) {
      if (w.children) { dirs.set(w.key, { title: w.title, up: at }); flat(w.children, w.key); } else links.push({ ...w, at });
    }
  }(want, ''));

  // The folder for a key, if there is one: the one made before, or one of that name in the right place.
  const claimed = new Set();
  const dirId = (key) => {
    if (!key) return rootId;
    if (now.folders[key]) return now.folders[key].id;
    const d = dirs.get(key), before = old.folders[key];
    let id = before && isDir(before.id) ? before.id : null;
    if (!id) {
      const up = dirId(d.up);
      const n = up && [...nodes.values()].find((x) => x.folder && x.parentId === up && x.title === d.title && !claimed.has(x.id));
      id = n ? n.id : null;
    }
    if (id) { claimed.add(id); now.folders[key] = { id, title: before && before.id === id ? before.title : d.title }; }
    return id;
  };
  for (const key of dirs.keys()) dirId(key);
  const makeDir = async (key) => {
    const id = dirId(key);
    if (id) return id;
    const { title, up } = dirs.get(key);
    const parentId = await makeDir(up);
    const n = await api.bookmarks.create({ parentId, title });
    nodes.set(n.id, { id: n.id, title, parentId, folder: true });
    now.folders[key] = { id: n.id, title };
    return n.id;
  };
  // Renamed on the homepage: renamed here, unless you gave it a name of your own.
  for (const [key, f] of Object.entries(now.folders)) {
    const { title } = dirs.get(key), n = nodes.get(f.id);
    if (f.title !== title && n.title === f.title) { await api.bookmarks.update(f.id, { title }); n.title = title; }
    f.title = title;
  }

  // Which bookmark is which: the ones remembered first, then by address (the expected folder before others).
  const found = new Map(), used = new Set();
  const take = (w, n) => { if (n) { found.set(w.key, n); used.add(n.id); } };
  for (const w of links) {
    const n = old.items[w.key] && nodes.get(old.items[w.key].id);
    if (n && !n.folder && !used.has(n.id)) take(w, n);
  }
  for (const near of [true, false]) {
    for (const w of links) {
      if (!found.has(w.key)) take(w, [...nodes.values()].find((n) => !n.folder && !used.has(n.id) && n.url === w.url && (!near || n.parentId === dirId(w.at))));
    }
  }
  for (const w of links) { // nothing remembered: one of that name in its folder is it, with an old address
    if (!was && !found.has(w.key)) take(w, [...nodes.values()].find((n) => !n.folder && !used.has(n.id) && n.title === w.title && n.parentId === dirId(w.at)));
  }

  for (const w of links) {
    const before = old.items[w.key];
    const fromId = before && (before.at ? (old.folders[before.at] || {}).id : rootId); // where the sync had put it
    let n = found.get(w.key);
    if (n) {
      if (n.title !== w.title || n.url !== w.url) { await api.bookmarks.update(n.id, { title: w.title, url: w.url }); st.updated += 1; }
      if (before && before.at !== w.at && n.parentId === fromId) {
        const parentId = await makeDir(w.at);
        if (parentId !== n.parentId) { await api.bookmarks.move(n.id, { parentId }); n.parentId = parentId; st.moved += 1; }
      }
    } else {
      const parentId = before && before.in !== fromId && isDir(before.in) ? before.in : await makeDir(w.at);
      const made = await api.bookmarks.create({ parentId, title: w.title, url: w.url });
      n = { id: made.id, parentId };
      nodes.set(n.id, { ...n, title: w.title, url: w.url, folder: false });
      st.added += 1;
    }
    now.items[w.key] = { id: n.id, at: w.at, in: n.parentId };
  }

  // Gone from the homepage: its bookmark goes, but the folder you had it in is remembered in case it returns
  // (an app being reinstalled, internet addresses while Nginx Proxy Manager is down).
  for (const [key, b] of Object.entries(old.items)) {
    if (now.items[key]) continue; // eslint-disable-line no-continue
    const n = nodes.get(b.id);
    if (n && !n.folder && !used.has(n.id)) { await api.bookmarks.remove(n.id); st.removed += 1; b.in = n.parentId; }
    now.items[key] = { id: '', at: b.at, in: b.in };
  }
  // Folders the sync made that are empty now, innermost first.
  const mine = Object.entries({ ...old.folders, ...now.folders }).sort((a, b) => b[0].length - a[0].length);
  for (const [key, f] of mine) {
    if (!isDir(f.id)) { delete now.folders[key]; continue; } // eslint-disable-line no-continue
    if ((await api.bookmarks.getChildren(f.id)).length) now.folders[key] = f;
    else { await api.bookmarks.remove(f.id); nodes.delete(f.id); delete now.folders[key]; }
  }
  return now;
}

/*
 * A newer version waiting on the homepage: { version, url } (the download for this browser), or null.
 * Remembered from the last sync that reached the homepage.
 */
async function noteUpdate(data, base) {
  const e = data && data.extension;
  const update = e && /^[\d.]+$/.test(String(e.version)) && compareVersions(e.version, MY_VERSION) > 0
    ? { version: String(e.version), url: `${base}${BROWSER === 'firefox' ? e.xpi : e.zip}` } : null;
  await api.storage.local.set({ update });
  return update;
}

// The badge: "!" (red) when something needs fixing, otherwise "↑" (blue) when an update is waiting.
async function setStatus(status) {
  await api.storage.local.set({ status });
  try {
    const bad = status.kind === 'error' || status.kind === 'setup';
    const { update } = await api.storage.local.get('update');
    await api.action.setBadgeText({ text: bad ? '!' : update ? '↑' : '' });
    if (bad) await api.action.setBadgeBackgroundColor({ color: '#d33' });
    else if (update) await api.action.setBadgeBackgroundColor({ color: '#1c7ed6' });
    if (!bad) await api.action.setTitle({ title: update ? `Unraid Home Bookmarks: version ${update.version} is available` : 'Unraid Home Bookmarks' });
  } catch { /* no badge here */ }
  return status;
}

let running = null;
// One sync at a time; a second request while one runs gets the same result.
function syncNow() {
  if (!running) running = runSync().finally(() => { running = null; });
  return running;
}

async function runSync() {
  const s = await getSettings();
  const at = new Date().toISOString();
  const prev = (await api.storage.local.get('status')).status || {};
  try {
    const data = await fetchList(s);
    await noteUpdate(data, cleanUrl(s.url));
    const want = layout(data, s);
    const links = countLinks(want);
    if (!links) {
      return setStatus({ ...prev, ok: false, kind: 'error', at, message: data.error ? `Your homepage couldn't list its apps (${data.error}). Nothing was changed.` : 'Your homepage listed nothing to bookmark with these settings, so the folder was left as it is.' });
    }
    const st = { added: 0, updated: 0, moved: 0, removed: 0 };
    const root = await rootFolder(s);
    if (!s.keepOrder) await reconcile(root, bare(want), st);
    // Following the homepage there is nothing to keep, but what is where is noted all the same, so switching
    // to your own arrangement later starts out knowing which bookmarks are the sync's.
    const { arranged } = s.keepOrder ? await api.storage.local.get('arranged') : {};
    await api.storage.local.set({ arranged: await arrange(root, want, st, arranged || null) });
    const changed = st.added + st.updated + st.moved + st.removed;
    return setStatus({
      ok: true, kind: 'ok', at, lastOk: at, links, ...st,
      message: changed ? `${links} bookmarks. ${[st.added && `${st.added} added`, st.updated && `${st.updated} updated`, st.moved && `${st.moved} moved`, st.removed && `${st.removed} removed`].filter(Boolean).join(', ')}.` : `${links} bookmarks, all up to date.`,
    });
  } catch (e) {
    const kind = e instanceof SyncError ? e.kind : 'error';
    return setStatus({ ...prev, ok: false, kind, at, message: e.message || String(e) });
  }
}

async function schedule() {
  const s = await getSettings();
  const minutes = Math.max(1, Math.min(1440, Number(s.minutes) || DEFAULTS.minutes));
  await api.alarms.clear('sync');
  await api.alarms.create('sync', { delayInMinutes: 0.5, periodInMinutes: minutes });
}
