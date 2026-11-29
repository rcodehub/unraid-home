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
 *   - Anything you add inside the folder yourself is removed at the next sync: the folder belongs to the sync.
 *   - Order: the one arranged in the homepage's Bookmarks window (A to Z until then), or, with "Keep the order
 *     I arrange in this browser", whatever order you drag them into here (new ones are added at the end).
 */

const api = globalThis.browser || globalThis.chrome;

const DEFAULTS = {
  url: '',            // the homepage, e.g. http://192.168.5.105:8484
  folder: 'Server',   // the folder's name
  place: 'bar',       // 'bar' (bookmarks bar / toolbar) or 'other' (Other bookmarks)
  which: 'home',      // 'home', 'internet' or 'both'
  groups: true,       // a sub-folder for each group on the page
  hidden: false,      // include apps hidden on the page
  keepOrder: false,   // keep the order you arrange in this browser (only add, rename and remove; new ones go last)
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
 * The order the homepage gives (data.order: ids, "@home" for the homepage itself, arranged in its Bookmarks
 * window): those come first, in that order; the rest follow A to Z. The homepage itself, unless placed, is
 * first. Homepages before 1.17 send no order: then it's the homepage, then A to Z.
 */
function bookmarkSort(order) {
  const pos = new Map((Array.isArray(order) ? order : []).map((id, n) => [String(id), n]));
  const rank = (b) => (pos.has(b.id) ? pos.get(b.id) : b.dashboard ? -1 : Infinity);
  return (a, b) => {
    const x = rank(a), y = rank(b);
    return x === y ? a.title.localeCompare(b.title) : x - y;
  };
}

// The folder's contents as they should be: [{ title, url }] and [{ title, children }].
function wanted(data, s) {
  const groupOrder = Array.isArray(data.groups) ? data.groups : [];
  const sort = bookmarkSort(data.order);
  // The homepage itself: with group sub-folders it sits above them; without, it is placed like any bookmark.
  const dash = data.items.find((i) => i.dashboard);
  const items = data.items.filter((i) => !i.dashboard && (s.hidden || !i.hidden));
  const plain = ({ title, url }) => ({ title, url });
  const section = (which) => {
    const top = dash && /^https?:/.test(href(dash[which])) ? [{ id: String(dash.id || '@home'), dashboard: true, title: String(dash.name), url: href(dash[which]) }] : [];
    const list = items.map((i) => ({ id: String(i.id || ''), title: String(i.name), url: href(i[which]), group: String(i.group || 'Apps') })).filter((b) => /^https?:/.test(b.url));
    if (!s.groups) return [...top, ...list].sort(sort).map(plain);
    const groups = [...new Set(list.map((b) => b.group))].sort((a, b) => {
      const x = groupOrder.indexOf(a), y = groupOrder.indexOf(b);
      return (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y) || a.localeCompare(b);
    });
    return [...top.map(plain), ...groups.map((g) => ({ title: g, children: list.filter((b) => b.group === g).sort(sort).map(plain) }))];
  };
  if (s.which === 'both') {
    return [{ title: 'Home network', children: section('home') }, { title: 'Internet', children: section('internet') }].filter((f) => f.children.length);
  }
  return section(s.which === 'internet' ? 'internet' : 'home');
}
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
 * Make one folder's children match `want`, touching as little as possible (so browser sync has little to do).
 * keep: leave everything where it is in the browser (your own order); only add (at the end), rename, update
 * and remove.
 */
async function reconcile(parentId, want, st, keep = false) {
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
      if (!keep && pos !== i) {
        await api.bookmarks.move(m.id, { parentId, index: i });
        order.splice(pos, 1); order.splice(i, 0, m.id);
        if (!folder) st.moved += 1;
      }
      if (folder) await reconcile(m.id, w.children, st, keep);
    } else {
      const n = await api.bookmarks.create({ parentId, ...(keep ? {} : { index: i }), title: w.title, ...(folder ? {} : { url: w.url }) });
      if (keep) order.push(n.id); else order.splice(i, 0, n.id);
      used.add(n.id);
      if (!folder) st.added += 1;
      if (folder) await reconcile(n.id, w.children, st, keep);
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
    const want = wanted(data, s);
    const links = countLinks(want);
    if (!links) {
      return setStatus({ ...prev, ok: false, kind: 'error', at, message: data.error ? `Your homepage couldn't list its apps (${data.error}). Nothing was changed.` : 'Your homepage listed nothing to bookmark with these settings, so the folder was left as it is.' });
    }
    const st = { added: 0, updated: 0, moved: 0, removed: 0 };
    await reconcile(await rootFolder(s), want, st, !!s.keepOrder);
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
