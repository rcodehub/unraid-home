'use strict';
/*
 * unraid-home — a self-populating homepage for Unraid.
 * Reads the Docker API (socket or socket-proxy), turns containers into tiles,
 * and stores user overrides + custom links in /config/settings.json.
 * No npm dependencies.
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// Settings file in /config (server-home.env) fills in options before anything reads them.
const envFile = require('./envfile').load(process.env.CONFIG_DIR || '/config');
if (envFile.loaded.length) console.log(`settings: ${envFile.loaded.length} option(s) from ${envFile.file}: ${envFile.loaded.join(', ')}`);
if (envFile.ignored.length) console.warn(`settings: ignored unknown or fixed option(s) in ${envFile.file}: ${envFile.ignored.join(', ')}`);
if (envFile.error) console.warn(`settings: ${envFile.error}`);

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const bool = (k, d) => /^(1|true|yes|on)$/i.test(env(k, String(d)));

/*
 * Configuration. Every value is resolved through options.js, which puts the Settings page first, then the
 * container's variables, then the built-in default — so changing something on the page takes effect on the
 * next request wherever the code reads it per request. Settings marked `restart` in the schema are the ones
 * captured once at start (timers, mounted folders, the login layer), and the page says so.
 */
const options = require('./options')({ configDir: env('CONFIG_DIR', '/config') });
options.load();

const CFG = {
  port: parseInt(env('PORT', '8080'), 10),
  configDir: env('CONFIG_DIR', '/config'),
  cfApiBase: env('CLOUDFLARE_API_BASE', ''),            // only used by the tests, against the mock API
  get cacheMs() { return options.num('CACHE_SECONDS') * 1000; },
};
for (const [, o] of options.BY_KEY) {
  if (!o.prop) continue;
  const read = o.type === 'bool' ? options.bool : o.type === 'number' ? options.num : options.str;
  Object.defineProperty(CFG, o.prop, { get: () => read(o.key), enumerable: true });
}
const { summarize } = require('./summaries');
const ipinfo = require('./ipinfo');
const { zipDirectory } = require('./zip');

// This app's version, shown at the bottom of the page (home network only).
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || ''; } catch { return ''; } })();
const events = require('./events')({ configDir: CFG.configDir });
const analytics = require('./analytics')({
  configDir: CFG.configDir, enabled: CFG.analytics, keepDays: CFG.analyticsDays, rawDays: CFG.analyticsRawDays, ipMode: CFG.analyticsIpMode,
});
const sec = require('./security')({ configDir: CFG.configDir, readOnly: () => CFG.readOnly, events, analytics, options });
const updates = require('./updates')({ file: CFG.updateFile });
const statsMod = require('./stats');
const stats = statsMod({
  disks: CFG.statsDisks ? statsMod.parseDisks(CFG.statsDisks)
    : [['Array', '/mnt/user'], ['Cache', '/mnt/cache']].filter(([, p]) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }).map(([label, p]) => ({ label, path: p })),
});
const notify = require('./notify')({ events, selected: () => settings.notifyEvents, title: () => settings.title || CFG.title, options });
// These two hold a connection and a cached token, so they are rebuilt when their settings change rather
// than reading each value per call. buildServices() is called again after the Settings page saves.
let cf; let npm;
// Cached result of the "can we reach NPM / Cloudflare" checks (see connectionStatus below).
const connCache = { at: 0, running: null, data: null };
// Nginx Proxy Manager's host list, kept for filtering the internet view (see npmHostsFresh).
const npmSeen = { at: 0, have: null, running: null };
function buildServices() {
  cf = require('./cloudflare')({
    token: CFG.cfToken, accountId: CFG.cfAccount, zoneId: CFG.cfZone, tunnelId: CFG.cfTunnel, apiBase: CFG.cfApiBase || undefined,
    service: CFG.cfService || `http://${CFG.npmForwardHost || CFG.hostIp || 'localhost'}:8080`,
    accessEmails: CFG.cfAccessEmails.split(/[,;\s]+/).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e)),
  });
  npm = require('./npm')({
    url: CFG.npmUrl, identity: CFG.npmUser, secret: CFG.npmPassword, forwardHost: CFG.npmForwardHost || CFG.hostIp,
    accessListId: CFG.npmAccessList, insecure: CFG.npmInsecure,
  });
  connCache.at = 0; connCache.data = null;
  npmSeen.at = 0; npmSeen.have = null;
}
buildServices();
const SETTINGS_FILE = path.join(CFG.configDir, 'settings.json');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SELF_ID = os.hostname(); // Docker sets the hostname to the short container id

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/* ------------------------------------------------------------------ Docker */

function dockerOptions(apiPath, method = 'GET') {
  const opts = { path: apiPath, method, headers: { Host: 'docker' } };
  if (CFG.dockerHost.startsWith('unix://')) {
    opts.socketPath = CFG.dockerHost.slice('unix://'.length);
  } else {
    const u = new URL(CFG.dockerHost.replace(/^tcp:/, 'http:'));
    opts.hostname = u.hostname;
    opts.port = u.port || 2375;
  }
  return opts;
}

function dockerRequest(apiPath, method = 'GET', timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const opts = dockerOptions(apiPath, method);
    const req = http.request(opts, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) { const e = new Error(`Docker API ${res.statusCode}: ${data.trim()}`); e.status = res.statusCode; return reject(e); }
        if (method !== 'GET') return resolve({ status: res.statusCode });
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Bad JSON from Docker API')); }
      });
    });
    req.on('error', (e) => reject(new Error(`Cannot reach Docker at ${CFG.dockerHost}: ${e.message}`)));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Docker API timed out')));
    req.end();
  });
}

const WEB_PORT_HINTS = [80, 443, 8080, 8443, 3000, 5000, 8000, 8081, 9000];

// IP of a container on a custom network (e.g. Unraid br0 / macvlan), if any.
function containerIp(c) {
  const mode = (c.HostConfig && c.HostConfig.NetworkMode) || '';
  if (mode === 'host' || mode === 'bridge' || mode === 'default' || mode.startsWith('container:')) return null;
  const nets = (c.NetworkSettings && c.NetworkSettings.Networks) || {};
  for (const [name, n] of Object.entries(nets)) {
    if (name !== 'bridge' && name !== 'host' && n && n.IPAddress) return n.IPAddress;
  }
  return null;
}

// Resolve Unraid's WebUI template, e.g. "http://[IP]:[PORT:8080]/".
// [HOST] is left for the browser to fill in (HOST_IP or the hostname in the address bar).
function resolveWebUI(tpl, c) {
  const ports = c.Ports || [];
  const published = ports.some((p) => p.PublicPort);
  const ip = published ? null : containerIp(c);
  return tpl
    .replace(/\[IP\]/gi, ip || '[HOST]')
    .replace(/\[PORT:(\d+)\]/gi, (_, priv) => {
      const m = ports.find((p) => String(p.PrivatePort) === priv && p.PublicPort);
      return m ? String(m.PublicPort) : priv;
    });
}

// No WebUI label: guess from the published TCP ports.
function guessUrl(c) {
  const rank = (p) => { const i = WEB_PORT_HINTS.indexOf(p.PrivatePort); return i === -1 ? 99 : i; };
  const tcp = (c.Ports || []).filter((p) => p.PublicPort && p.Type === 'tcp');
  if (!tcp.length) return null;
  tcp.sort((a, b) => rank(a) - rank(b) || a.PublicPort - b.PublicPort);
  const p = tcp[0];
  const proto = [443, 8443].includes(p.PrivatePort) ? 'https' : 'http';
  return `${proto}://[HOST]:${p.PublicPort}/`;
}

function shortImage(image) {
  if (!image || image.startsWith('sha256:')) return '';
  const noDigest = image.split('@')[0];
  const last = noDigest.slice(noDigest.lastIndexOf('/') + 1);
  return last.split(':')[0];
}

const truthy = (v) => /^(1|true|yes|on)$/i.test(v || '');

// Where a container can be reached, for telling which container a proxy host forwards to (see npm.ownerOf).
// Kept beside the scan, never sent to the page.
function netOf(c) {
  const ips = Object.values((c.NetworkSettings && c.NetworkSettings.Networks) || {}).map((n) => String((n && n.IPAddress) || '').toLowerCase()).filter(Boolean);
  const ports = (c.Ports || []).filter((p) => !p.Type || p.Type === 'tcp');
  return {
    ips: [...new Set(ips)],
    privatePorts: [...new Set(ports.map((p) => Number(p.PrivatePort)).filter(Boolean))],
    publicPorts: [...new Set(ports.map((p) => Number(p.PublicPort)).filter(Boolean))],
  };
}

// The ports to show: the ones published on the server, or with an address of its own the ones it listens on.
function shownPorts(c) {
  const n = netOf(c);
  return (n.publicPorts.length ? n.publicPorts : n.privatePorts).sort((a, b) => a - b).slice(0, 6);
}

function toApp(c) {
  const L = c.Labels || {};
  const id = ((c.Names && c.Names[0]) || c.Id.slice(0, 12)).replace(/^\//, '');
  const tpl = L['homepage.url'] || L['net.unraid.docker.webui'] || '';
  let url = tpl ? resolveWebUI(tpl, c) : null;
  let urlSource = tpl ? (L['homepage.url'] ? 'label' : 'unraid') : null;
  if (!url && !CFG.onlyWebUI) { url = guessUrl(c); if (url) urlSource = 'ports'; }
  const img = shortImage(c.Image);
  const icon = L['homepage.icon'] || L['net.unraid.docker.icon'] ||
    (CFG.iconCdn && img ? CFG.iconCdn.replace('{name}', encodeURIComponent(img.toLowerCase())) : '');
  const sum = summarize({ labels: L, id, image: c.Image, shortImage: img, templatesDir: CFG.templatesDir });
  return {
    id,
    summary: sum.summary,
    summarySource: sum.source,
    categories: sum.categories,
    name: L['homepage.name'] || id,
    url,
    urlSource,
    remoteUrl: L['homepage.remote-url'] || '',
    tail: tailnet.fromLabels(L, id),
    icon,
    group: L['homepage.group'] || 'Apps',
    description: L['homepage.description'] || '',
    image: c.Image,
    state: c.State,
    status: c.Status,
    health: /\(unhealthy\)/i.test(c.Status || '') ? 'unhealthy' : /\(health: starting\)/i.test(c.Status || '') ? 'starting' : '',
    update: updates.has(c.Image),
    ports: shownPorts(c),
    version: String(L['org.opencontainers.image.version'] || '').trim().slice(0, 40),
    imageId: c.ImageID || '',
    hidden: truthy(L['homepage.hide']),
    self: !!SELF_ID && c.Id.startsWith(SELF_ID),
  };
}

const tailnet = require('./tailnet');
const insights = require('./insights')({ request: dockerRequest, options: dockerOptions, configDir: CFG.configDir, activityOn: () => CFG.dockerActivity });

let cache = { at: 0, apps: null, error: null };

// Alerts for containers that stopped or got a newer image (only after the first scan, so startup isn't noisy).
const updateNotified = new Set();
function watchChanges(before, now) {
  const prev = new Map((before || []).map((a) => [a.id, a]));
  for (const a of now) {
    if (a.self) continue;
    const p = prev.get(a.id);
    if (p && p.state === 'running' && a.state !== 'running' && a.state !== 'restarting') events.add({ type: 'container_stopped', detail: `${a.name} is ${a.state}` });
    if (a.update) {
      if (!updateNotified.has(a.id)) { updateNotified.add(a.id); if (before) events.add({ type: 'update_available', detail: `${a.name} (${shortImage(a.image) || a.image})` }); }
    } else updateNotified.delete(a.id);
  }
}
let inflight = null;

async function getApps() {
  if (cache.apps && !cache.error && Date.now() - cache.at < CFG.cacheMs) return cache;
  if (!inflight) {
    inflight = dockerRequest('/containers/json?all=1')
      .then((list) => {
        const before = cache.apps;
        cache = { at: Date.now(), apps: list.map(toApp), error: null, nets: new Map(list.map((c) => [toApp(c).id, netOf(c)])) };
        syncDetected(cache.apps);
        watchChanges(before, cache.apps);
      })
      .catch((e) => { cache = { at: Date.now(), apps: cache.apps || [], error: e.message }; })
      .finally(() => { inflight = null; });
  }
  await inflight;
  return cache;
}

/* ---------------------------------------------------------------- Settings */

/*
 * settings.json layout (version 2) — one entry per container, keyed by container name:
 *
 *   "apps": {
 *     "sonarr": {
 *       "hidden": false,                         <- removed from the homepage?
 *       "custom":   { "name": "TV", "group": "Media" },   <- your edits (blank = use detected)
 *       "detected": { "name": "sonarr", "url": "...", "icon": "...", ... },  <- last scan, for reference
 *       "firstSeen": "2026-10-17T18:20:00.000Z",
 *       "proxy": false,                          <- "no proxy": never give it an NPM proxy host (absent = allowed)
 *       "autoProxy": false,                      <- never create its proxy host automatically (Create / Add all still can)
 *       "proxyName": "tv"                        <- name in its automatic address (tv.example.com) instead of the container's
 *     }
 *   },
 *   "links": [ ...custom links... ],
 *   "title": "My Server",                 <- set in Edit mode; overrides the TITLE variable
 *   "groups": ["Media", "Downloads", ...] <- group order; empty groups you created live here too
 *   "unraidGroup": "Server"               <- group of the built-in Unraid tile
 *   "layouts": { "Media": "list" }        <- per-group tile layout: grid (default) | list | row | compact
 *   "tiles": { "arrange": "above", "iconSize": 72 }  <- how tiles look (TILE_LOOK), only what differs from the defaults
 *   "pageLayout": "columns"               <- groups "stacked" (default), side by side in "columns", or placed anywhere ("free")
 *   "positions": { "Media": { "x": 5, "y": 40, "w": 30 } }  <- "free" layout: left edge and width in % of the page, top in px
 *   "remoteDomain": "example.com"         <- main domain: containers get https://<container-name>.example.com as their Remote URL
 *   "theme": "t_ab12cd34ef"               <- active theme id (a built-in id like "nord", or one of "themes")
 *   "mode": "auto"                        <- default light/dark for visitors: auto | light | dark
 *   "themes": [ { id, name, light, dark, common } ]   <- your custom themes
 *   "npmAutoSince": "2026-10-20T10:00:00.000Z"  <- when automatic proxy-host creation was turned on ("new containers only" counts from here)
 *   "bookmarkOrder": ["@home", "unraid", "plex"]  <- your order for the bookmarks (ids; "@home" is the homepage itself); the rest follow A to Z
 *   "bookmarkFolders": [{ "id": "@fm3dia", "name": "Media", "items": ["plex", "sonarr"] }]  <- your own folders in the bookmarks; their ids can be in bookmarkOrder too
 *
 * Entries are created the first time a container is seen and are kept even if the
 * container is stopped or removed, so everything comes back as you left it.
 * The file can be edited by hand; changes are picked up automatically.
 */

const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const EDITABLE = ['name', 'url', 'remoteUrl', 'tailnetUrl', 'icon', 'group', 'description', 'summary'];
const DETECTED_KEYS = ['name', 'image', 'url', 'remoteUrl', 'icon', 'group', 'description', 'summary'];

const DEFAULT_GROUP = 'Apps';
const LINK_GROUP = 'Links';
const UNRAID_GROUP = 'Server';

const GROUP_LAYOUTS = ['grid', 'list', 'row', 'compact'];

/*
 * How tiles look, on top of whichever colour theme is active. Per setting: the default, then either the
 * allowed values or [min, max]. Only what differs from the defaults is stored. public/js/tiles-ui.js has the
 * same defaults (a test compares them).
 */
const TILE_LOOK = {
  arrange: ['beside', ['beside', 'above']], // icon beside the text, or above it
  align: ['center', ['center', 'left']], // with the icon above
  width: [0, 80, 360], // smallest tile width in px; 0 = automatic
  frame: ['card', ['card', 'outline', 'plain']],
  iconSize: [42, 24, 128],
  iconBack: ['rounded', ['rounded', 'circle', 'square', 'none']],
  name: [true],
  nameSize: [15, 11, 24],
  nameLines: [1, 1, 3],
  detail: [true],
  status: ['end', ['end', 'corner', 'icon', 'name', 'above', 'below', 'edge', 'none']],
  statusText: ['none', ['none', 'state', 'uptime']],
  // extra lines from Docker, home network only
  usage: [false],
  net: [false],
  ports: [false],
  version: [false],
  // 'theme' = whatever the colour theme says
  border: ['theme', ['theme', 'none', 'thin', 'medium', 'thick']],
  borderStyle: ['solid', ['solid', 'dashed', 'dotted', 'double']],
  borderColor: ['theme', ['theme', 'accent', 'status', 'strong', 'custom']],
  borderHex: ['#e8590c', 'colour'],
  shade: ['none', ['none', 'flat', 'fade']],
  shadeColor: ['accent', ['accent', 'status', 'neutral', 'custom']],
  shadeHex: ['#e8590c', 'colour'],
  shadeStrength: [14, 4, 40], // %
  shadow: ['theme', ['theme', 'none', 'soft', 'strong', 'raised', 'glow']],
};
function cleanTiles(v, strict) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, [def, a, b]] of Object.entries(TILE_LOOK)) {
    let x = v[k];
    if (x === undefined) continue;
    if (typeof def === 'number') {
      x = typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : NaN;
      if (Number.isFinite(x) && !(k === 'width' && x <= 0)) x = Math.min(b, Math.max(a, x));
      else if (k === 'width' && x <= 0) x = 0;
    }
    if (a === 'colour') x = cleanColor(x);
    const ok = a === 'colour' ? !!x : typeof def === 'boolean' ? typeof x === 'boolean' : typeof def === 'number' ? !Number.isNaN(x) : a.includes(x);
    if (!ok) { if (strict) throw new HttpError(400, `Bad value for "${k}"`); continue; }
    if (x !== def) out[k] = x;
  }
  return out;
}
const PAGE_LAYOUTS = ['stacked', 'columns', 'free'];

const MODES = ['auto', 'light', 'dark'];
const THEME_ID = /^[a-zA-Z0-9_-]{1,40}$/;
const MAX_THEMES = 50;

let settings = {
  apps: Object.create(null), links: [], title: '', groups: [], unraidGroup: '', layouts: {}, pageLayout: 'stacked', positions: {}, remoteDomain: '',
  themes: [], theme: '', mode: 'auto', notifyEvents: null, pages: [], groupPages: {}, npmAutoSince: '', bookmarkOrder: [], bookmarkFolders: [], tiles: {},
};

// The bookmark order: ids of apps and links (and BM_HOME, the homepage itself), unique, in order.
const BM_HOME = '@home';
const BM_ORDER_ID = /^[@A-Za-z0-9][\w.:@-]{0,99}$/;
function cleanBookmarkOrder(v) {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x) => typeof x === 'string' && BM_ORDER_ID.test(x)))].slice(0, 500);
}
// Your own bookmark folders. A bookmark is in one folder at most, and two folders can't share a name (browsers
// allow it, but nobody could tell them apart). Anything that doesn't fit is left out.
const BM_FOLDER_ID = /^@f[a-z0-9]{1,12}$/;
function cleanBookmarkFolders(v) {
  const out = [], names = new Set(), ids = new Set(), taken = new Set();
  for (const f of Array.isArray(v) ? v.slice(0, 50) : []) {
    if (!f || typeof f.id !== 'string' || !BM_FOLDER_ID.test(f.id) || typeof f.name !== 'string') continue;
    const name = f.name.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60).trim(); // eslint-disable-line no-control-regex
    if (!name || ids.has(f.id) || names.has(name.toLowerCase())) continue;
    ids.add(f.id); names.add(name.toLowerCase());
    const items = cleanBookmarkOrder(f.items).filter((id) => !id.startsWith('@') && !taken.has(id));
    for (const id of items) taken.add(id);
    out.push({ id: f.id, name, items });
  }
  return out;
}

// "https://Home.Example.com/" -> "home.example.com"; anything that isn't a plausible domain -> ''
function cleanDomain(v) {
  if (typeof v !== 'string') return '';
  const d = v.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/^\*?\./, '').replace(/\.$/, '');
  return d.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : '';
}

const remoteDomain = () => settings.remoteDomain || cleanDomain(CFG.remoteDomain);

// One DNS label: what goes before the main domain (npm in npm.example.com).
const PROXY_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const defaultProxyName = (id) => String(id).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');

// The address a container gets when no Remote URL was set for it: https://<name>.<domain>, where the name is
// the one chosen on the Proxies page (Rename) or else the container's own name.
function autoRemoteUrl(id, name) {
  const domain = remoteDomain();
  const host = name || defaultProxyName(id);
  if (!domain || !host || host.length > 63) return '';
  const url = CFG.remoteTemplate.replace(/\{name\}/g, host).replace(/\{domain\}/g, domain);
  return /^https?:\/\/[^\s]+$/i.test(url) ? url : '';
}

function cleanPos(p) {
  if (!p || typeof p !== 'object') return null;
  const x = Number(p.x), y = Number(p.y), w = Number(p.w);
  if (![x, y, w].every(Number.isFinite)) return null;
  const cw = Math.min(100, Math.max(10, Math.round(w * 10) / 10));
  return { x: Math.min(100 - cw, Math.max(0, Math.round(x * 10) / 10)), y: Math.min(20000, Math.max(0, Math.round(y))), w: cw };
}

function cleanPositions(v) {
  const out = {};
  if (v && typeof v === 'object') {
    for (const [g, p] of Object.entries(v)) {
      const name = cleanGroupName(g);
      const pos = cleanPos(p);
      if (name && name !== '__proto__' && pos) out[name] = pos;
    }
  }
  return out;
}

function cleanLayouts(v) {
  const out = {};
  if (v && typeof v === 'object') {
    for (const [g, l] of Object.entries(v)) {
      const name = cleanGroupName(g);
      if (name && name !== '__proto__' && GROUP_LAYOUTS.includes(l) && l !== 'grid') out[name] = l; // grid is the default
    }
  }
  return out;
}

// Group names: trimmed, max 60 chars, no control characters.
function cleanGroupName(v) {
  // eslint-disable-next-line no-control-regex
  const s = (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
  return s;
}
function uniqueGroups(list) {
  const out = [];
  for (const g of Array.isArray(list) ? list : []) {
    const n = cleanGroupName(g);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
let settingsMtime = 0;
let settingsError = null; // set if settings.json can't be parsed; we then refuse to overwrite it

function pickStrings(obj, keys) {
  const out = {};
  if (obj && typeof obj === 'object') for (const k of keys) if (typeof obj[k] === 'string' && obj[k]) out[k] = obj[k];
  return out;
}

function normalizeEntry(e) {
  if (!e || typeof e !== 'object') e = {};
  // Version 1 files stored edits flat on the entry ({ name, group, hidden }).
  const v1 = !('custom' in e) && !('detected' in e);
  return {
    hidden: typeof e.hidden === 'boolean' ? e.hidden : null, // null = decide from label on next scan
    ...(e.pinned === true ? { pinned: true } : {}),
    custom: pickStrings(v1 ? e : e.custom, EDITABLE),
    detected: pickStrings(e.detected, DETECTED_KEYS),
    ...(e.firstSeen ? { firstSeen: String(e.firstSeen) } : {}),
    ...(e.proxy === false ? { proxy: false } : {}),
    ...(e.autoProxy === false ? { autoProxy: false } : {}),
    ...(PROXY_NAME.test(e.proxyName || '') ? { proxyName: e.proxyName } : {}),
  };
}

const PAGE_NAME_MAX = 30, MAX_PAGES = 12;
function cleanPages(v) {
  const out = [];
  for (const p of Array.isArray(v) ? v : []) {
    const n = cleanGroupName(p).slice(0, PAGE_NAME_MAX);
    if (n && !out.includes(n) && out.length < MAX_PAGES) out.push(n);
  }
  return out.length > 1 ? out : []; // one page means "no tabs"
}
function cleanGroupPages(v, pages) {
  const out = {};
  if (v && typeof v === 'object' && pages.length) {
    for (const [g, p] of Object.entries(v)) {
      const name = cleanGroupName(g);
      if (name && name !== '__proto__' && pages.includes(p) && p !== pages[0]) out[name] = p; // first page is the default, so not stored
    }
  }
  return out;
}

// Turn whatever was in settings.json (or an import) into a clean settings object.
// 1.3.0 briefly kept these three in settings.json. Move them to options.json, which owns settings now.
function migrateSessionSettings(raw) {
  if (!raw || typeof raw !== 'object') return;
  const patch = {};
  if (typeof raw.requireLoginLan === 'boolean') patch.REQUIRE_LOGIN_LAN = raw.requireLoginLan;
  if (typeof raw.sessionLanMinutes === 'number') patch.SESSION_TIMEOUT_LAN = raw.sessionLanMinutes;
  if (typeof raw.sessionRemoteMinutes === 'number') patch.SESSION_TIMEOUT_REMOTE = raw.sessionRemoteMinutes;
  if (!Object.keys(patch).length) return;
  try { options.set(patch); console.log(`settings: moved ${Object.keys(patch).join(', ')} into options.json`); }
  catch (e) { console.warn(`settings: could not move sign-in settings (${e.message})`); }
}

function normalizeSettings(s) {
  const apps = Object.create(null);
  for (const [id, e] of Object.entries((s && s.apps) || {})) if (VALID_ID.test(id)) apps[id] = normalizeEntry(e);
  const pages = cleanPages(s.pages);
  return {
    apps,
    links: Array.isArray(s.links) ? s.links.filter((l) => l && typeof l === 'object' && l.id).map((l) => { const o = { ...l }; if (o.pinned !== true) delete o.pinned; return o; }) : [],
    title: typeof s.title === 'string' ? s.title.trim().slice(0, 100) : '',
    groups: uniqueGroups(s.groups),
    unraidGroup: cleanGroupName(s.unraidGroup),
    layouts: cleanLayouts(s.layouts),
    pageLayout: PAGE_LAYOUTS.includes(s.pageLayout) ? s.pageLayout : 'stacked',
    positions: cleanPositions(s.positions),
    remoteDomain: cleanDomain(s.remoteDomain),
    themes: cleanThemeList(s.themes),
    theme: typeof s.theme === 'string' && THEME_ID.test(s.theme) ? s.theme : '',
    mode: MODES.includes(s.mode) ? s.mode : 'auto',
    notifyEvents: Array.isArray(s.notifyEvents) ? s.notifyEvents.filter((x) => typeof x === 'string').slice(0, 40) : null,
    pages,
    groupPages: cleanGroupPages(s.groupPages, pages),
    npmAutoSince: typeof s.npmAutoSince === 'string' && Number.isFinite(Date.parse(s.npmAutoSince)) ? new Date(s.npmAutoSince).toISOString() : '',
    bookmarkOrder: cleanBookmarkOrder(s.bookmarkOrder),
    bookmarkFolders: cleanBookmarkFolders(s.bookmarkFolders),
    tiles: cleanTiles(s.tiles),
  };
}

function loadSettings() {
  let st;
  try { st = fs.statSync(SETTINGS_FILE); } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Could not read ${SETTINGS_FILE}: ${e.message}`);
    return;
  }
  if (st.mtimeMs === settingsMtime) return; // unchanged since last load/save
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    migrateSessionSettings(raw);
    settings = normalizeSettings(raw);
    settingsMtime = st.mtimeMs;
    if (settingsError) console.log(`${SETTINGS_FILE} is readable again`);
    settingsError = null;
  } catch (e) {
    if (!settingsError) console.error(`Could not parse ${SETTINGS_FILE}: ${e.message} — changes will not be saved until it is fixed`);
    settingsError = e.message;
  }
}

// The object that is written to settings.json (and offered as the "export").
function serializeSettings() {
  const apps = {};
  for (const id of Object.keys(settings.apps).sort((a, b) => a.localeCompare(b))) apps[id] = settings.apps[id];
  const out = { version: 2 };
  if (settings.title) out.title = settings.title;
  out.groups = settings.groups;
  if (settings.unraidGroup) out.unraidGroup = settings.unraidGroup;
  if (Object.keys(settings.layouts).length) out.layouts = settings.layouts;
  if (settings.pageLayout !== 'stacked') out.pageLayout = settings.pageLayout;
  if (Object.keys(settings.positions).length) out.positions = settings.positions;
  if (settings.remoteDomain) out.remoteDomain = settings.remoteDomain;
  if (settings.theme) out.theme = settings.theme;
  if (settings.mode !== 'auto') out.mode = settings.mode;
  if (Array.isArray(settings.notifyEvents)) out.notifyEvents = settings.notifyEvents;
  if (settings.pages.length) { out.pages = settings.pages; if (Object.keys(settings.groupPages).length) out.groupPages = settings.groupPages; }
  if (settings.themes.length) out.themes = settings.themes;
  if (settings.npmAutoSince) out.npmAutoSince = settings.npmAutoSince;
  if (settings.bookmarkOrder.length) out.bookmarkOrder = settings.bookmarkOrder;
  if (settings.bookmarkFolders.length) out.bookmarkFolders = settings.bookmarkFolders;
  if (Object.keys(settings.tiles).length) out.tiles = settings.tiles;
  out.apps = apps;
  out.links = settings.links;
  return out;
}

async function writeSettings() {
  if (settingsError) {
    throw new HttpError(503, `Not saving: settings.json has an error (${settingsError}). Fix or delete the file.`);
  }
  await fsp.mkdir(CFG.configDir, { recursive: true });
  const tmp = `${SETTINGS_FILE}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(serializeSettings(), null, 2)}\n`);
  await fsp.rename(tmp, SETTINGS_FILE);
  settingsMtime = (await fsp.stat(SETTINGS_FILE)).mtimeMs;
}

// Serialise writes so concurrent saves can't interleave.
let saveChain = Promise.resolve();
function saveSettings() {
  const p = saveChain.then(writeSettings);
  saveChain = p.catch(() => {});
  return p;
}

function entryFor(id) {
  if (!settings.apps[id]) settings.apps[id] = { hidden: null, custom: {}, detected: {} };
  return settings.apps[id];
}

// Record every container we see. Runs after each successful scan; writes only if something changed.
function syncDetected(apps) {
  loadSettings();
  if (settingsError) return;
  let changed = false;
  const now = new Date().toISOString();
  for (const a of apps) {
    const isNew = !settings.apps[a.id];
    const e = entryFor(a.id);
    if (!e.firstSeen) { e.firstSeen = now; changed = true; }
    if (typeof e.hidden !== 'boolean') { e.hidden = a.hidden; changed = true; } // honour homepage.hide label once
    // A stopped container reports no port mappings, so keep the URL from when it was running.
    const keys = a.state === 'running' || isNew ? DETECTED_KEYS : DETECTED_KEYS.filter((k) => k !== 'url');
    for (const k of keys) {
      const v = a[k] || '';
      if ((e.detected[k] || '') !== v) {
        if (v) e.detected[k] = v; else delete e.detected[k];
        changed = true;
      }
    }
  }
  if (changed) saveSettings().catch((err) => console.error(`Could not save settings: ${err.message}`));
}

function applySettings(app) {
  const e = settings.apps[app.id] || { hidden: null, custom: {}, detected: {} };
  const auto = {};
  for (const k of EDITABLE) auto[k] = app[k] || '';
  // Stopped containers report no port mappings, so their live URL is unreliable; use the remembered one.
  if (app.state !== 'running' && e.detected.url) auto.url = e.detected.url;
  // Remote URL: the container's own label, else (if a domain is set) https://<container-name>.<domain> for anything with a web UI.
  let fromDomain = false;
  if (!auto.remoteUrl && (auto.url || e.custom.url)) { auto.remoteUrl = autoRemoteUrl(app.id, e.proxyName); fromDomain = !!auto.remoteUrl; }
  const { tail, ...rest } = app;
  if (CFG.tailnetLinks) auto.tailnetUrl = tailnet.urlOf(tail, tailnet.cleanTailnet(CFG.tailnetName));
  // On the tailnet, but its address can't be made up until the tailnet's name is known.
  const tailnetNeedsName = CFG.tailnetLinks && !!tail && !auto.tailnetUrl && !e.custom.tailnetUrl;
  const out = { ...rest, auto, custom: { ...e.custom }, firstSeen: e.firstSeen || null, tailnetNeedsName };
  for (const k of EDITABLE) out[k] = e.custom[k] || auto[k];
  out.url = out.url || null;
  if (!CFG.tailnetLinks || e.custom.tailnetUrl === '-') out.tailnetUrl = ''; // "-" = not on the tailnet view
  if (e.custom.remoteUrl === '-') out.remoteUrl = ''; // "-" = keep this tile off the remote view
  // The address was made up from the main domain, not typed in or set by a label: the internet view only
  // trusts it when Nginx Proxy Manager really has a host for it (REMOTE_ONLY_PROXIED).
  out.remoteAuto = fromDomain && !e.custom.remoteUrl;
  out.hidden = typeof e.hidden === 'boolean' ? e.hidden : app.hidden;
  out.pinned = e.pinned === true;
  return out;
}

/*
 * Nginx Proxy Manager's host list for the internet view and the bookmarks file. Read at most once a minute,
 * and again straight after any change on the Proxies page. A routine refresh never makes a page load wait:
 * it gets the last list while a fresh one loads. Right after a change (or the very first time) it waits for
 * the fresh list, for up to four seconds, so what you just created or removed shows straight away.
 */
function npmHostsFresh(maxAgeMs = 60e3) {
  if (!npm.configured) return Promise.resolve(null);
  if (npmSeen.have && Date.now() - npmSeen.at < maxAgeMs) return Promise.resolve(npmSeen.have);
  if (!npmSeen.running) {
    npmSeen.running = npm.hosts()
      .then((have) => { npmSeen.have = have; npmSeen.at = Date.now(); return have; })
      .catch((e) => {
        console.error(`npm: could not list proxy hosts for the internet view: ${e.message}`);
        npmSeen.at = Date.now() - maxAgeMs + 15e3; // try again in 15 seconds (and serve the last list meanwhile)
        return npmSeen.have;
      })
      .finally(() => { npmSeen.running = null; });
  }
  // Merely due a routine refresh: serve the last list now. Just changed on the Proxies page (at = 0) or never
  // read: wait for the fresh one, but no more than four seconds.
  if (npmSeen.have && npmSeen.at > 0) return Promise.resolve(npmSeen.have);
  return Promise.race([npmSeen.running, new Promise((r) => { setTimeout(() => r(npmSeen.have), 4000).unref(); })]);
}

/*
 * Home-network links on the internet view need the server's LAN address. HOST_IP if it is set, otherwise
 * the address you last opened the homepage by from home (a private IPv4 address or a plain LAN name such
 * as "tower" or "tower.local"). Kept in memory only.
 */
let lastLanHost = '';
const PRIVATE_V4 = /^(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$/;
function rememberLanHost(hostHeader) {
  const h = String(hostHeader || '').toLowerCase().replace(/:\d+$/, '');
  if (PRIVATE_V4.test(h) || /^[a-z0-9-]{1,63}(\.(local|lan|home|internal|home\.arpa))?$/.test(h)) {
    if (h !== 'localhost') lastLanHost = h;
  }
}

/*
 * "Probably at home": the visitor's public address matches the server's own. Only used to choose which
 * links the internet view starts on. It grants nothing: providers that put many customers behind one
 * address (CGNAT) would match too, so the visitor still needs the password and still has no Edit.
 */
const myPublic = { v4: '', v6: '', at: 0 };
let publicIpBusy = false;
async function refreshPublicIp() {
  if (!CFG.remoteLanLinks || publicIpBusy) return;
  publicIpBusy = true;
  const urls = env('PUBLIC_IP_URL', '') ? [env('PUBLIC_IP_URL', '')] : ['https://1.1.1.1/cdn-cgi/trace', 'https://[2606:4700:4700::1111]/cdn-cgi/trace'];
  for (const u of urls) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(5000) });
      const m = (await r.text()).match(/^ip=([0-9a-f.:]+)$/im);
      if (!m) continue;
      if (m[1].includes(':')) myPublic.v6 = m[1].toLowerCase(); else myPublic.v4 = m[1];
    } catch { /* no IPv6, or offline: fine */ }
  }
  myPublic.at = Date.now();
  publicIpBusy = false;
}
function probablyHome(ip) {
  const a = String(ip || '').toLowerCase().replace(/^::ffff:/, '');
  if (!a) return false;
  if (myPublic.v4 && a === myPublic.v4) return true;
  if (myPublic.v6 && a.includes(':')) {
    const p64 = (x) => x.split(':').slice(0, 4).join(':');
    return p64(a) === p64(myPublic.v6);
  }
  return false;
}

async function buildPayload(ctx) {
  loadSettings();
  const { apps, error, at } = await getApps();
  let list = apps.filter((a) => CFG.showSelf || !a.self).map(applySettings);
  if (!CFG.showStopped) list = list.filter((a) => a.state === 'running');
  if (CFG.onlyWebUI) list = list.filter((a) => a.url);

  // Remembered containers that no longer exist on the server (only meaningful after a good scan).
  const present = new Set(apps.map((a) => a.id));
  const missing = error ? [] : Object.entries(settings.apps)
    .filter(([id]) => !present.has(id))
    .map(([id, e]) => ({
      id,
      name: e.custom.name || e.detected.name || id,
      image: e.detected.image || '',
      icon: e.custom.icon || e.detected.icon || '',
      firstSeen: e.firstSeen || null,
    }));

  const links = settings.links.map((l) => ({ ...l, group: l.group || LINK_GROUP }));
  if (CFG.unraidLink) {
    links.unshift({
      id: 'unraid', builtin: true, name: 'Unraid', url: 'http://[HOST]/', group: settings.unraidGroup || UNRAID_GROUP,
      icon: 'https://raw.githubusercontent.com/rcodehub/Unraid-CA-Apps/refs/heads/main/templates/unraid-home.png',
      description: 'Server dashboard',
    });
  }

  // Group order: the saved order first (including empty groups you created), then any others A–Z.
  const inUse = new Set([...list.map((a) => a.group), ...links.map((l) => l.group)]);
  const groups = [...settings.groups, ...[...inUse].filter((g) => !settings.groups.includes(g)).sort((a, b) => a.localeCompare(b))];

  const remote = !!(ctx && ctx.remote);
  /*
   * Is an app's internet address one that really works? With Nginx Proxy Manager set up, an address made
   * up from the main domain only counts if NPM has a proxy host for it (wherever that host forwards: on
   * Unraid it is often the container's name and internal port, which this page cannot check). One typed in
   * by hand (or set by a label) always counts. Used for the remote view's tiles and the bookmarks file.
   */
  /*
   * An app whose own address has no proxy host, but which a host made outside this page forwards to
   * (movies.example.com for plex), uses that host's address instead (npm.adoptions).
   */
  const have = npm.configured ? await npmHostsFresh() : null; // read once for both uses below
  const adopted = await npmAdopted(have);
  const adopt = (a) => (adopted.has(a.id)
    ? { ...a, remoteUrl: adopted.get(a.id), ...(a.auto ? { auto: { ...a.auto, remoteUrl: adopted.get(a.id) } } : {}) } : a);
  list = list.map(adopt);
  let proxied = null;
  if (npm.configured && CFG.remoteOnlyProxied) {
    let byId = new Map();
    try { byId = new Map((await npmItems()).map((i) => [i.id, i])); } catch { /* Docker scan failed: nothing proven */ }
    proxied = (a) => { const it = byId.get(a.id); return adopted.has(a.id) || !!(have && it && npm.matchOf(it, have) !== 'new'); };
  }
  const internetOk = (x) => !!x.remoteUrl && (!x.remoteAuto || !proxied || proxied(x));
  let shownApps = list, shownLinks = links, shownGroups = groups, shownMissing = missing;
  if (!remote) {
    // Measured in the background; the page gets the latest figures there are.
    if (settings.tiles.usage || settings.tiles.net) insights.refreshUsage(list);
    if (settings.tiles.version) insights.refreshImages();
    if (CFG.dockerAttention) insights.refreshProblems(list);
    shownApps = list.map(({ imageId, ...a }) => ({ ...a, usage: insights.usageOf(a.id), imageCreated: insights.imageCreated(imageId), remoteStatus: uptime.get(a.id), internet: internetOk(a) }));
    shownLinks = links.map((l) => (l.builtin ? l : { ...l, tailnetUrl: CFG.tailnetLinks && l.tailnetUrl !== '-' ? l.tailnetUrl || '' : '', remoteStatus: uptime.get(l.id), internet: !!l.remoteUrl }));
  }
  let remoteLinks = null;
  let lanAddress = () => ''; // over the internet, signed in: an app's home-network address
  if (remote) {
    /*
     * Over the internet only tiles with a Remote URL appear, and they link to that address, so the payload
     * carries no container images, settings or error details. When Nginx Proxy Manager is set up, an
     * address made up from the main domain only counts if NPM has a host that reaches that app; one you
     * typed yourself always counts. Someone signed in with the password can also get each app's LAN
     * address, for the Home network switch; nobody else ever sees a LAN address.
     */
    const signedIn = !!(ctx && ctx.authed && !ctx.bypass);
    const lanHost = CFG.hostIp || lastLanHost;
    const lanOn = signedIn && CFG.remoteLanLinks && !!lanHost;
    const lanOf = (u) => {
      if (!lanOn || !u) return '';
      const h = lanHost.includes(':') && !lanHost.startsWith('[') ? `[${lanHost}]` : lanHost;
      const v = u.replace(/\[HOST\]/gi, h);
      return /^https?:\/\//i.test(v) ? v : '';
    };
    lanAddress = lanOf;
    // Tailnet addresses follow the same rule. A page opened through Tailscale Serve or TSDProxy arrives here
    // too, as those are proxies, so this is also how a phone on the tailnet gets them.
    const tailOn = signedIn && CFG.tailnetLinks;
    const slim = (x, internet) => ({
      id: x.id, name: x.name, url: internet ? x.remoteUrl : '', pinned: !!x.pinned, icon: x.icon, group: x.group,
      description: x.description || '', summary: x.summary || '', state: x.state, status: '',
      internet, ...(lanOn ? { lanUrl: lanOf(x.url) } : {}), ...(tailOn && x.tailnetUrl && x.tailnetUrl !== '-' ? { tailnetUrl: x.tailnetUrl } : {}),
    });
    const keep = (x) => x.internet || !!x.lanUrl || !!x.tailnetUrl;
    shownApps = list.filter((a) => !a.hidden).map((a) => slim(a, internetOk(a))).filter(keep);
    shownLinks = links.filter((l) => !l.builtin || lanOn).map((l) => slim(l, !!l.remoteUrl && !l.builtin)).filter(keep);
    if (lanOn && !myPublic.at) refreshPublicIp(); // first signed-in visit: look it up now, not in 30 minutes
    remoteLinks = { lan: lanOn && [...shownApps, ...shownLinks].some((x) => x.lanUrl), home: lanOn && probablyHome(ctx && ctx.ip) };
    shownMissing = [];
    const used = new Set([...shownApps, ...shownLinks].map((x) => x.group));
    shownGroups = groups.filter((g) => used.has(g));
  }

  /*
   * This homepage itself, for the bookmarks file and the bookmarks extension: its tile is normally off
   * (SHOW_SELF), but a bookmark to the dashboard is the first one you want. Left out when its tile is shown,
   * since it is then an app like the others.
   *   url       its home-network address, with [HOST] like the tiles ('' if this isn't running in Docker)
   *   internet  its internet address, when that really works
   *   lanUrl    over the internet, signed in: its home-network address
   */
  let dashboard = null;
  if (!list.some((a) => a.self)) {
    const me = apps.find((a) => a.self);
    const mine = me ? adopt(applySettings(me)) : null;
    dashboard = { name: settings.title || CFG.title, url: '', internet: '' };
    if (mine) {
      if (!remote) { dashboard.url = mine.url || ''; dashboard.internet = internetOk(mine) ? mine.remoteUrl : ''; }
      else { const lan = lanAddress(mine.url); if (lan) dashboard.lanUrl = lan; }
    }
  }

  const isShown = (id) => shownApps.some((a) => a.id === id) || shownLinks.some((l) => l.id === id);
  const shownFolders = !remote ? settings.bookmarkFolders
    : settings.bookmarkFolders.map((f) => ({ ...f, items: f.items.filter(isShown) })).filter((f) => f.items.length);

  return {
    dashboard,
    title: settings.title || CFG.title, hostIp: remote ? '' : CFG.hostIp, newTab: CFG.newTab,
    version: remote ? '' : VERSION, extension: !remote && extensionAvailable(),
    extensionVersion: remote ? '' : EXT_VERSION, extensionUpdates: remote ? [] : extensionUpdates(),
    clock: { style: CFG.clock, face: CFG.clockFace, h24: CFG.clock24h, seconds: CFG.clockSeconds, date: CFG.clockDate },
    remoteDomain: remote ? '' : settings.remoteDomain, remoteDomainDefault: remote ? '' : cleanDomain(CFG.remoteDomain),
    stats: remote || !CFG.showStats ? null : { ...stats.sample(), containers: { running: apps.filter((a) => a.state === 'running').length, total: apps.length } },
    monitor: remote ? null : { uptime: CFG.uptimeChecks, minutes: CFG.uptimeMinutes, updatesFile: updates.available(), items: uptime.all().map((x) => ({ ...x, name: (list.find((a) => a.id === x.id) || links.find((l) => l.id === x.id) || {}).name || x.id })) },
    notify: remote ? null : { channels: notify.channels(), catalog: notify.catalog.map((c) => ({ id: c.id, label: c.label })), chosen: notify.chosen() },
    docker: remote ? null : {
      attention: CFG.dockerAttention ? insights.problems(list.filter((a) => !a.hidden)) : null,
      top: CFG.dockerTop, activity: CFG.dockerActivity, disk: CFG.dockerDisk, details: CFG.dockerDetails,
    },
    dockerControls: !remote && CFG.dockerControls && !!ctx && ctx.canEdit,
    // Remote gets only the on/off flag, so opening an app from the remote view is still counted; the
    // dashboard itself (and its settings) stay on the LAN.
    analytics: remote ? { enabled: CFG.analytics } : { enabled: CFG.analytics, ipMode: CFG.analyticsIpMode, keepDays: CFG.analyticsDays, rawDays: CFG.analyticsRawDays },
    settingsPage: remote ? null : { restartNeeded: options.describe().restartNeeded },
    cloudflare: remote ? null : { configured: cf.configured, domain: remoteDomain(), service: cf.service, access: cf.accessEmails.length > 0 },
    npm: remote ? null : {
      configured: npm.configured, url: npm.displayUrl, forwardHost: npm.forwardHost,
      auto: npm.configured && CFG.npmAutoSync, scope: CFG.npmAutoScope, minutes: CFG.npmSyncMinutes,
    },
    readOnly: ctx ? !ctx.canEdit : CFG.readOnly, locked: !!(ctx && ctx.locked && !ctx.canEdit), remote, auth: ctx ? sec.status(ctx) : { enabled: false },
    remoteLinks, homeInternetLinks: !remote && CFG.homeInternetLinks,
    // here = this visitor comes from a tailnet address: only decides which links the page starts on.
    tailnet: CFG.tailnetLinks && [...shownApps, ...shownLinks].some((x) => x.tailnetUrl || x.tailnetNeedsName)
      ? { here: tailnet.fromTailnet(ctx && ctx.ip), needsName: remote ? 0 : shownApps.filter((a) => a.tailnetNeedsName && !a.hidden).length } : null,
    scannedAt: at, error: remote && error ? 'unavailable' : error, settingsError: remote && settingsError ? 'unreadable' : settingsError,
    apps: shownApps, missing: shownMissing, links: shownLinks, groups: shownGroups,
    layouts: settings.layouts, pageLayout: settings.pageLayout, positions: settings.positions, pages: settings.pages, groupPages: settings.groupPages,
    // Over the internet only what that view shows, so neither a hidden app nor a folder holding only hidden
    // ones is given away.
    bookmarkFolders: shownFolders,
    bookmarkOrder: remote ? settings.bookmarkOrder.filter((id) => id === BM_HOME || isShown(id) || shownFolders.some((f) => f.id === id)) : settings.bookmarkOrder,
    themes: settings.themes, theme: settings.theme, mode: settings.mode, tiles: settings.tiles,
  };
}

/* ------------------------------------------------------- Security checklist */

/*
 * How the page is protected, as a short checklist for the Security overview. Each item is
 * { id, state: 'good' | 'warn' | 'bad' | 'info', title, detail, where } — `where` names the place to change it.
 * "Exposed" means the page looks reachable from the internet: a main domain is set, or internet visits
 * were recorded lately. Some advice only matters then.
 */
function securityChecks(stats) {
  const s = sec.summary();
  const exposed = !!remoteDomain() || !!(stats && (stats.totals.visitsRemote || stats.totals.loginFail || stats.totals.blocked || stats.totals.probes));
  const out = [];
  const add = (id, state, title, detail, where) => out.push({ id, state, title, detail, where: where || '' });
  const mins = (n) => (n >= 120 && n % 60 === 0 ? `${n / 60} hours` : `${n} minutes`);

  if (!s.auth) add('login', 'bad', 'The login is turned off', 'Anyone who can reach the page can use and change it. Only leave it off if something else protects the page.', 'Container variable AUTH');
  else add('login', 'good', 'The login is on', `Visitors from the internet always have to sign in. The password is ${s.passwordSource === 'env' ? 'set by the PASSWORD variable' : s.passwordSource === 'generated' ? 'the one generated at first start' : 'one you chose'} and is stored only as a salted hash.`, s.passwordSource === 'env' ? 'Unraid template → Password' : 'Edit mode → Security → Change password');

  if (s.auth) {
    if (s.twofa) add('twofa', s.recoveryLeft < 3 ? 'warn' : 'good', 'Authenticator sign-in is set up', `${s.recoveryLeft} recovery code${s.recoveryLeft === 1 ? '' : 's'} left.${s.recoveryLeft < 3 ? ' Make new ones before you run out.' : ''} Signing in takes the password or a code.`, 'Edit mode → Security');
    else add('twofa', exposed ? 'warn' : 'info', 'No authenticator app', 'An authenticator app lets you sign in with a code from your phone, and its recovery codes get you back in if you lose the password.', 'Edit mode → Security');
  }

  add('edits', s.remoteReadOnly ? 'good' : 'bad', s.remoteReadOnly ? 'Changes only from your home network' : 'Changes are allowed from the internet',
    s.remoteReadOnly ? 'Edit mode, Settings and password changes refuse anything that arrives through a tunnel or proxy, even when signed in.' : 'Someone with your password could rearrange the page or change settings from anywhere. Turn on "Changes only from my home network".',
    'Settings → Signing in and access');

  const lk = s.lockout;
  add('lockout', lk.attempts <= 10 ? 'good' : 'warn', 'Wrong passwords lock an address out',
    `${lk.attempts} wrong in ${mins(lk.windowMinutes)} locks that address out for ${mins(lk.minutes)}, doubling each time up to a day.${lk.allowsPassword ? ' The right password still works during a lockout (only one try every 10 seconds).' : ' A locked-out address can\'t sign in at all until it ends.'} Every address is also limited to ${s.rateLimit} requests a minute.`,
    'Settings → Signing in and access (advanced)');

  const rm = s.sessionMinutes.remote;
  add('session', rm === 0 ? 'warn' : 'good', rm === 0 ? 'Internet sign-ins never expire' : `Internet sign-ins expire after ${mins(rm)} idle`,
    rm === 0 ? 'A browser that signed in from outside stays signed in for good. A timeout limits the damage of a lost phone or a shared computer.' : 'Sign-ins from your home network follow their own timeout.', 'Settings → Signing in and access');

  add('home', s.requireLoginLan ? 'good' : 'info', s.requireLoginLan ? 'Your home network has to sign in too' : 'No login on your home network',
    s.requireLoginLan ? 'Everyone signs in, at home as well.' : 'Anyone on your home network (and anything on it, like a guest\'s phone) can use and change the page without the password. Fine for most homes; turn on the home-network login if not.',
    'Settings → Signing in and access');

  const geo = s.geoAllow.length ? `Only ${s.geoAllow.join(', ')} can reach the page` : s.geoBlock.length ? `${s.geoBlock.join(', ')} ${s.geoBlock.length === 1 ? 'is' : 'are'} refused` : '';
  if (geo) add('geo', 'good', 'Country filter is on', `${geo}. Countries come from Cloudflare.`, 'Settings → Signing in and access');
  else add('geo', 'info', 'No country filter', exposed ? `Internet visitors from every country can reach the login.${stats && stats.countries.length ? ` Attacks lately came from ${stats.countries.slice(0, 4).map((c) => c.name).join(', ')}.` : ''} If you only use it from home countries, an allow-list (or a Cloudflare WAF rule) cuts most of the noise.` : 'Only matters once the page is reachable from the internet.', 'Settings → Signing in and access');

  if (exposed) {
    add('access', cf.configured && cf.accessEmails.length ? 'good' : 'info', cf.configured && cf.accessEmails.length ? 'Cloudflare Access is set up by the helper' : 'Cloudflare Access: not checked',
      cf.configured && cf.accessEmails.length ? `Only ${cf.accessEmails.join(', ')} get past Cloudflare's own login.` : 'This page can\'t see whether Cloudflare Access is in front of it. A Cloudflare Access login stops strangers before they ever reach this page, and is the strongest protection you can add.',
      'Cloudflare dashboard → Zero Trust → Access');
  }

  const dockerHost = options.str('DOCKER_HOST');
  const viaProxy = /^tcp:|^https?:/i.test(dockerHost);
  if (CFG.dockerControls) add('docker', 'warn', 'Container controls are on', 'The page can start, stop and restart containers (home network only, signed in). Turn them off if you don\'t use them.', 'Settings → Which apps appear');
  else add('docker', viaProxy ? 'good' : (exposed ? 'info' : 'good'), viaProxy ? 'Docker through a socket proxy' : 'Docker socket mounted directly',
    viaProxy ? 'The page reaches Docker through a proxy that only allows what you let through.' : 'The page only ever reads the container list, but the socket itself would allow much more if this container were broken into. A socket proxy limits it to listing containers.',
    'docs/security.md → Docker socket proxy');

  const channels = notify.channels();
  const chosen = new Set(notify.chosen());
  const watched = ['lockout', 'login_new_country'].filter((e) => chosen.has(e));
  if (!channels.length) add('alerts', exposed ? 'warn' : 'info', 'No alerts set up', 'Nothing tells you when someone gets locked out or signs in from a new country. Add ntfy, Gotify, Discord, a webhook or email.', 'Settings → Alerts');
  else add('alerts', watched.length ? 'good' : 'warn', watched.length ? `Alerts go to ${channels.join(', ')}` : 'Alerts are set up, but not for sign-in trouble',
    watched.length ? `You're told about ${watched.map((e) => (e === 'lockout' ? 'lockouts' : 'sign-ins from a new country')).join(' and ')}.` : 'Tick lockouts and sign-ins from a new country so you hear about attacks.', 'Edit mode → Security → Alerts');

  if (!CFG.analytics) add('history', 'info', 'Visitor history is off', 'Nothing is recorded, so attacks can\'t be seen here.', 'Settings → Visitor history');
  else if (CFG.analyticsIpMode !== 'full') add('history', 'info', `Visitor addresses are ${CFG.analyticsIpMode === 'none' ? 'not recorded' : 'partly hidden'}`, 'Good for privacy, but you can\'t tell attackers apart or look them up.', 'Settings → Visitor history');

  if (s.allowedHosts) add('hosts', 'good', 'Only your own host names are answered', `${s.allowedHosts} host name${s.allowedHosts === 1 ? '' : 's'} allowed; anything else is refused, which blocks DNS-rebinding tricks.`, 'Settings → Signing in and access (advanced)');
  else if (exposed) add('hosts', 'info', 'Any host name is answered', 'Listing the names you use (like home.example.com and the server\'s address) refuses requests for anything else.', 'Settings → Signing in and access (advanced)');

  return out;
}

/* ------------------------------------------------------- Connection status (NPM + Cloudflare) */

// Each check is a real call to someone else's API, so results are cached for a minute and the two run
// side by side. A failure is a normal answer here ({ ok: false, error }), not an error response.
async function checkOne(name, mod) {
  if (!mod.configured) return { configured: false, ok: false, error: '' };
  const t0 = Date.now();
  try {
    const r = await mod.check();
    return { configured: true, ok: true, error: '', ms: Date.now() - t0, ...r };
  } catch (e) {
    console.warn(`${name} check failed: ${e.message}`);
    return { configured: true, ok: false, ms: Date.now() - t0, error: e.message };
  }
}

function connectionStatus(fresh = false) {
  const now = Date.now();
  if (!fresh && connCache.data && now - connCache.at < 60e3) return Promise.resolve(connCache.data);
  if (connCache.running) return connCache.running;
  connCache.running = (async () => {
    const [npmR, cfR] = await Promise.all([checkOne('npm', npm), checkOne('cloudflare', cf)]);
    connCache.data = { checkedAt: new Date().toISOString(), npm: npmR, cloudflare: cfR };
    connCache.at = Date.now();
    connCache.running = null;
    return connCache.data;
  })();
  return connCache.running;
}

/* ------------------------------------------------------------------ Uptime of remote addresses */

function uptimeTargets() {
  loadSettings();
  const out = [];
  for (const a of (cache.apps || []).filter((x) => CFG.showSelf || !x.self).map(applySettings)) {
    const url = adoptedUrls.get(a.id) || a.remoteUrl; // a host made outside this page stands in (npmAdopted)
    if (!a.hidden && a.state === 'running' && /^https?:\/\//i.test(url || '')) out.push({ id: a.id, name: a.name, url });
  }
  for (const l of settings.links) {
    if (/^https?:\/\//i.test(l.remoteUrl || '') && l.remoteUrl !== '-') out.push({ id: l.id, name: l.name || l.id, url: l.remoteUrl });
  }
  return out;
}
const uptime = require('./uptime')({
  targets: uptimeTargets,
  events,
  minutes: CFG.uptimeMinutes,
  // Each check moves that app's availability counters; a change of state is also logged, so the
  // dashboard can show both "99.2% over 30 days" and when the outages were.
  onCheck: (t, up, was) => {
    analytics.check(t.id, t.name, up);
    if (was && was !== 'down' && !up) analytics.record({ kind: 'uptime_down', detail: t.id, appName: t.name });
    if (was === 'down' && up) analytics.record({ kind: 'uptime_up', detail: t.id, appName: t.name });
  },
});

/* ------------------------------------------------------------------ Nginx Proxy Manager sync */

/*
 * Every container that could have a proxy host: it has a web UI and a Remote URL, and so a public host name
 * that should reach a LAN address. Containers hidden from the homepage, and ones set to "no proxy", are
 * included and flagged rather than left out, so the panel can still show — and remove — a host that exists
 * for them. `auto` says whether automatic creation would make one for it.
 */
async function npmItems() {
  loadSettings();
  const { apps, error } = await getApps();
  if (error) throw new HttpError(502, `Docker scan failed: ${error}`);
  const fwd = npm.forwardHost || 'localhost';
  const since = Date.parse(settings.npmAutoSince || '') || 0;
  const items = [];
  // This homepage is included even when its own tile is off: it is reached through its proxy host too, and
  // without it that host would look like one no container uses (and be offered for removal).
  for (const a of apps.map(applySettings)) {
    if (!a.remoteUrl || !a.url) continue;
    try {
      const r = new URL(a.remoteUrl);
      const l = new URL(a.url.replace(/\[HOST\]/gi, fwd));
      if (!/^https?:$/.test(l.protocol)) continue;
      const e = settings.apps[a.id] || {};
      const off = e.proxy === false;          // "no proxy": never, by anything
      const noAuto = e.autoProxy === false;   // never automatically; Create and Add all still can
      // "New containers only" means ones first seen after automatic creation was turned on.
      const inScope = CFG.npmAutoScope === 'all' || (since > 0 && Date.parse(a.firstSeen || '') >= since);
      items.push({
        id: a.id, name: a.name, domain: r.hostname.toLowerCase(), scheme: l.protocol.slice(0, -1),
        host: l.hostname, port: Number(l.port) || (l.protocol === 'https:' ? 443 : 80),
        // This homepage is never given a host automatically or by Add all missing (that would put it on the
        // internet unasked); its own Create button still can.
        hidden: !!a.hidden, off, noAuto, auto: !a.self && !a.hidden && !off && !noAuto && inScope,
        ...(a.self ? { self: true } : {}),
        // Renamable on the Proxies page: only addresses made up from the main domain (not typed in or labelled).
        ...(a.remoteAuto ? { proxyName: e.proxyName || '', defaultName: defaultProxyName(a.id) } : {}),
        // A host made outside this page that forwards here may stand in for the address (npm.adoptions):
        // only for one made up from the main domain with the container's own name.
        adoptable: !!a.remoteAuto && !e.proxyName,
      });
    } catch { /* unusable address: skip it */ }
  }
  return items.sort((x, y) => x.domain.localeCompare(y.domain));
}

// Every container (with or without a web address) and the server's own addresses, so a proxy host can be
// traced to the container it forwards to (npm.ownerOf).
function npmContext(items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const nets = cache.nets || new Map();
  return {
    containers: (cache.apps || []).map(applySettings).map((a) => ({ id: a.id, name: a.name, hidden: !!a.hidden, ...(nets.get(a.id) || {}), item: byId.get(a.id), ...(a.self ? { self: true } : {}) })),
    serverHosts: [...new Set([npm.forwardHost, CFG.hostIp, lastLanHost].filter(Boolean).map((h) => String(h).toLowerCase()))],
  };
}

/*
 * Apps whose internet address is a host made outside this page (see npm.adoptions): Map(app id -> its
 * address, e.g. https://movies.example.com/). Worked out with each page load from NPM's cached host list,
 * and remembered for the internet uptime checks.
 */
let adoptedUrls = new Map();
async function npmAdopted(have) {
  if (!npm.configured) { adoptedUrls = new Map(); return adoptedUrls; }
  if (!have) return adoptedUrls;
  let items;
  try { items = await npmItems(); } catch { return adoptedUrls; }
  const out = new Map();
  for (const [id, h] of npm.adoptions(items, have, npmContext(items), remoteDomain())) {
    const it = items.find((i) => i.id === id);
    const name = String((h.domain_names || [])[0] || '').toLowerCase();
    if (it && name) {
      out.set(id, `https://${name}/`);
    }
  }
  adoptedUrls = out;
  return out;
}

function npmReady() {
  if (!npm.configured) throw new HttpError(400, 'Nginx Proxy Manager is not set up. Set NPM_URL, NPM_USER and NPM_PASSWORD on the container.');
}

// The panel's view: every candidate, plus hosts under the main domain that no container claims.
const npmPlan = async () => { const items = await npmItems(); return { ...(await npm.plan(items, remoteDomain(), npmContext(items))), forwardHost: npm.forwardHost }; };

/*
 * Automatic creation. A one-minute tick reads the settings each time, so turning it on or off, changing the
 * scope or the interval on the Settings page takes effect without a restart. It only ever creates — it never
 * removes — and it skips hidden containers and anything set to "no proxy" (which Remove sets).
 */
let npmLastRun = 0;
async function npmAutoSync() {
  npmLastRun = Date.now();
  try {
    const items = (await npmItems()).filter((i) => i.auto);
    if (!items.length) return;
    const made = (await npm.create(items, null, npmContext(items), remoteDomain())).filter((r) => r.ok);
    if (made.length) {
      events.add({ type: 'npm_created', detail: made.map((r) => r.domain).join(', ') });
      console.log(`npm sync: created ${made.length} proxy host(s) automatically: ${made.map((r) => r.domain).join(', ')}`);
    }
  } catch (e) {
    console.error(`npm sync: ${e.message}`);
  }
}
function npmAutoTick() {
  if (!npm.configured || !CFG.npmAutoSync) return;
  loadSettings();
  if (!settings.npmAutoSince && !settingsError) {
    // Turned on from the container variable rather than the page: "from now on" starts now.
    settings.npmAutoSince = new Date().toISOString();
    saveSettings().catch(() => {});
  }
  if (Date.now() - npmLastRun >= Math.max(1, CFG.npmSyncMinutes) * 60e3) npmAutoSync();
}

/* ------------------------------------------------------------------ Groups */

const detectedGroup = (e) => e.detected.group || DEFAULT_GROUP;
const appGroup = (e) => e.custom.group || detectedGroup(e);

function setAppGroup(e, group) {
  if (group === detectedGroup(e)) delete e.custom.group; else e.custom.group = group;
}

// Every group currently holding something (remembered containers included).
function groupsInUse() {
  const s = new Set();
  for (const e of Object.values(settings.apps)) s.add(appGroup(e));
  for (const l of settings.links) s.add(l.group || LINK_GROUP);
  if (CFG.unraidLink) s.add(settings.unraidGroup || UNRAID_GROUP);
  return s;
}

// Move everything in group `from` into group `to` (used by rename and delete).
function moveGroupMembers(from, to) {
  for (const e of Object.values(settings.apps)) if (appGroup(e) === from) setAppGroup(e, to);
  for (const l of settings.links) if ((l.group || LINK_GROUP) === from) l.group = to;
  if ((settings.unraidGroup || UNRAID_GROUP) === from) settings.unraidGroup = to === UNRAID_GROUP ? '' : to;
}

function requireGroupName(v, field = 'Group name') {
  const n = cleanGroupName(v);
  if (!n) throw new HttpError(400, `${field} is required`);
  return n;
}

/* ------------------------------------------------------------- Validation */

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cleanUrl(v, field) {
  const s = str(v, 2000);
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) throw new HttpError(400, `${field} must start with http:// or https://`);
  return s;
}

function cleanEntry(b, { requireName = false, requireUrl = false } = {}) {
  if (!b || typeof b !== 'object') throw new HttpError(400, 'Expected a JSON object');
  const out = {};
  const name = str(b.name, 100);
  if (name) out.name = name; else if (requireName) throw new HttpError(400, 'Name is required');
  const url = cleanUrl(b.url, 'URL');
  if (url) out.url = url; else if (requireUrl) throw new HttpError(400, 'URL is required');
  const remoteUrl = str(b.remoteUrl, 2000) === '-' ? '-' : cleanUrl(b.remoteUrl, 'Remote URL');
  if (remoteUrl) out.remoteUrl = remoteUrl;
  const tailnetUrl = str(b.tailnetUrl, 2000) === '-' ? '-' : cleanUrl(b.tailnetUrl, 'Tailnet URL');
  if (tailnetUrl) out.tailnetUrl = tailnetUrl;
  const iconStr = str(b.icon, 2000);
  const icon = ICON_UPLOAD.test(iconStr) ? iconStr : cleanUrl(b.icon, 'Icon');
  if (icon) out.icon = icon;
  const group = cleanGroupName(b.group);
  if (group) out.group = group;
  const summary = str(b.summary, 400);
  if (summary) out.summary = summary;
  const description = str(b.description, 200);
  if (description) out.description = description;
  if (typeof b.hidden === 'boolean') out.hidden = b.hidden;
  if (typeof b.pinned === 'boolean') out.pinned = b.pinned;
  return out;
}

/* ------------------------------------------------------------------ Themes */

// A theme is { name, light: {palette}, dark: {palette}, common: {...} }. Everything is validated down to
// known keys and safe values, so a theme (including an imported one) can't put anything odd into the page.
const PALETTE_KEYS = ['bg', 'bg2', 'surface', 'text', 'muted', 'border', 'accent', 'titleColor', 'groupColor'];
const ENUMS = {
  shadow: ['none', 'soft', 'strong'],
  density: ['compact', 'comfortable', 'spacious'],
  font: ['system', 'serif', 'mono', 'rounded'],
  bgSize: ['cover', 'contain', 'tile'],
};
const RANGES = { radius: [0, 32], borderWidth: [0, 4], titleSize: [14, 48], tileOpacity: [20, 100], tileBlur: [0, 30], bgDim: [0, 90], bgBlur: [0, 30] };
const BG_UPLOAD = /^backgrounds\/[a-f0-9]{16}\.(png|jpe?g|webp|gif)$/;
const ICON_UPLOAD = /^icons\/[a-f0-9]{16}\.(png|jpe?g|webp|gif)$/;
const MAX_ICON = 512 * 1024;

function cleanColor(v) {
  if (typeof v !== 'string') return '';
  const m = v.trim().match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!m) return '';
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return `#${h.toLowerCase()}`;
}

function cleanPalette(p) {
  const out = {};
  if (p && typeof p === 'object') for (const k of PALETTE_KEYS) { const c = cleanColor(p[k]); if (c) out[k] = c; }
  return out;
}

function cleanThemeCommon(c, strict) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  for (const [k, [min, max]] of Object.entries(RANGES)) {
    if (c[k] === undefined || c[k] === '') continue;
    const n = Number(c[k]);
    if (Number.isFinite(n)) out[k] = Math.min(max, Math.max(min, Math.round(n)));
  }
  for (const [k, allowed] of Object.entries(ENUMS)) if (allowed.includes(c[k])) out[k] = c[k];
  const img = str(c.bgImage, 2000);
  if (img) {
    if (/^https?:\/\//i.test(img) || BG_UPLOAD.test(img)) out.bgImage = img;
    else if (strict) throw new HttpError(400, 'Background image must be an http(s) address or an image uploaded here');
  }
  if (typeof c.customCss === 'string' && c.customCss.trim()) out.customCss = c.customCss.slice(0, 8000);
  return out;
}

function cleanTheme(b, strict = true) {
  if (!b || typeof b !== 'object') throw new HttpError(400, 'Expected a theme object');
  const name = str(b.name, 40);
  if (!name) throw new HttpError(400, 'A theme needs a name');
  return { name, light: cleanPalette(b.light), dark: cleanPalette(b.dark), common: cleanThemeCommon(b.common, strict) };
}

function cleanThemeList(list) {
  const out = [];
  for (const t of Array.isArray(list) ? list : []) {
    if (!t || typeof t.id !== 'string' || !THEME_ID.test(t.id) || out.some((x) => x.id === t.id)) continue;
    try { out.push({ id: t.id, ...cleanTheme(t, false) }); } catch { /* skip unreadable themes */ }
    if (out.length >= MAX_THEMES) break;
  }
  return out;
}

// Raw image upload: the first bytes must really be PNG / JPEG / GIF / WebP.
function imageExt(buf) {
  if (buf.length < 12) return '';
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}

const MAX_UPLOAD = 8 * 1024 * 1024;

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (tooBig) return;
      if (size > max) {
        tooBig = true;
        chunks.length = 0;
        reject(new HttpError(413, `File too large (limit ${Math.round(max / 1048576)} MB)`));
        // Give the 413 a moment to go out, then stop reading rather than accept an endless upload.
        setTimeout(() => req.destroy(), 100).unref();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readJson(req) {
  // Requiring application/json blocks cross-site "simple" form/text posts (CSRF).
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    return Promise.reject(new HttpError(415, 'Content-Type must be application/json'));
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new HttpError(413, 'Body too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ Routes */

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = type.startsWith('application/json') ? JSON.stringify(body) : body;
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}

async function handleApi(req, res, rawPath, ctx) {
  const m = req.method;
  if (rawPath === '/api/health') return send(res, 200, { ok: true });
  if (await sec.handleAuthApi(req, res, rawPath, ctx, { send, readJson, HttpError })) return undefined;
  if (rawPath === '/api/home' && m === 'GET') {
    if (!ctx.remote) rememberLanHost(req.headers.host);
    return send(res, 200, await buildPayload(ctx));
  }

  /*
   * GET /api/bookmarks — every app and link with its home-network and internet address, for the
   * Unraid Home Bookmarks browser extension (extension/ in the repo), which keeps a bookmarks folder in step
   * with it. Home network only, and read-only. It follows the same login rules as the page: open on your
   * home network unless the home-network login is on, in which case sign in to the page in that browser.
   *   home      the address the tile opens, with the server's address filled in (HOST_IP, or the address
   *             this was asked on, exactly as the page does)
   *   internet  the internet address, only when it really works (with NPM: it has a proxy host)
   */
  if (rawPath === '/api/bookmarks' && m === 'GET') {
    if (ctx.remote) throw new HttpError(403, 'Bookmark sync only works on your home network');
    rememberLanHost(req.headers.host);
    noteExtension(new URL(req.url, 'http://x').searchParams, ctx.ip);
    const d = await buildPayload(ctx);
    const asked = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '').replace(/^(?![a-z0-9.-]+$|[0-9a-f:.]+$).*$/, '');
    let host = d.hostIp || asked;
    if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`; // IPv6
    const http = (u) => (/^https?:\/\/\S+$/i.test(u || '') ? u : '');
    const items = [...d.apps, ...d.links].map((i) => ({
      id: i.id, name: i.name || i.id, group: i.group || 'Apps', hidden: !!i.hidden,
      home: http(String(i.url || '').replace(/\[HOST\]/gi, host)),
      internet: i.internet ? http(i.remoteUrl) : '',
    })).filter((i) => i.home || i.internet);
    // The dashboard itself, first ("dashboard": true; the extension puts it at the top of the folder). Its
    // home address falls back to the one this list was asked on, which is the homepage by definition.
    if (d.dashboard) {
      const hostPort = String(req.headers.host || '').toLowerCase();
      const here = /^([a-z0-9.-]+|\[[0-9a-f:.]+\])(:\d{1,5})?$/.test(hostPort) ? `http${ctx.ci && ctx.ci.secure ? 's' : ''}://${hostPort}/` : '';
      const home = http(String(d.dashboard.url || '').replace(/\[HOST\]/gi, host)) || here;
      if (home || d.dashboard.internet) items.unshift({ id: BM_HOME, dashboard: true, name: d.dashboard.name, group: '', hidden: false, home, internet: http(d.dashboard.internet) });
    }
    // The extension this homepage carries, so an older install can say an update is waiting (and where).
    const extension = extensionAvailable() && EXT_VERSION
      ? { version: EXT_VERSION, zip: '/downloads/unraid-home-bookmarks.zip', xpi: '/downloads/unraid-home-bookmarks.xpi' } : null;
    // order: your arrangement (ids, "@home" for the homepage); ids not in it follow A to Z.
    // folders: your own folders [{ id, name, items: [ids] }]; an app in one goes there, not in its group's.
    return send(res, 200, { title: d.title, groups: d.groups, order: d.bookmarkOrder || [], folders: d.bookmarkFolders || [], items, extension, error: d.error || null, at: new Date().toISOString() });
  }

  /*
   * GET /api/ipinfo?ip=13.213.9.122 — the address popup on the Visitors and Activity panels (home network
   * only): who the address is registered to (RDAP, the modern WHOIS) and its reverse DNS, for public
   * addresses, plus everything the visitor history recorded from it.
   */
  if (rawPath === '/api/ipinfo' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'Address details are only shown from your home network');
    const ip = ipinfo.normalize(new URL(req.url, 'http://x').searchParams.get('ip'));
    if (!ip) throw new HttpError(400, 'That is not an IP address');
    const [who, seen] = await Promise.all([ipinfo.lookup(ip), analytics.history(ip)]);
    return send(res, 200, { ...who, seen });
  }

  /*
   * GET /api/analytics/events?filter=blocked|allowed|all&internet=1&cursor=…&limit=50 — the Recent activity
   * list on the Visitors panel, a page at a time (home network only). `next` in the answer fetches the next page.
   */
  if (rawPath === '/api/analytics/events' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'The visitor history is only shown from your home network');
    if (!CFG.analytics) return send(res, 200, { events: [], next: null, enabled: false });
    const q = new URL(req.url, 'http://x').searchParams;
    const filter = ['blocked', 'allowed', 'all'].includes(q.get('filter')) ? q.get('filter') : 'blocked';
    return send(res, 200, await analytics.events({ filter, internet: q.get('internet') === '1', cursor: q.get('cursor') || '', limit: Number(q.get('limit')) || 50 }));
  }

  /*
   * GET /api/security/overview?days=7 — the Security overview on the Visitors panel (home network only):
   * a checklist of how the page is protected, who is locked out right now, and the last few days' attacks
   * and sign-ins from the internet.
   */
  if (rawPath === '/api/security/overview' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'The security overview is only shown from your home network');
    const days = Number(new URL(req.url, 'http://x').searchParams.get('days')) || 7;
    const stats = CFG.analytics ? await analytics.security(days) : null;
    return send(res, 200, { checks: securityChecks(stats), lockouts: sec.lockouts(), stats, analytics: CFG.analytics });
  }

  // POST /api/security/unlock { "key": "203.0.113.9" } — lift a login lockout early (home network only).
  if (rawPath === '/api/security/unlock' && m === 'POST') {
    if (!ctx.canEdit) throw new HttpError(403, 'Lockouts can only be lifted from your home network');
    const b = await readJson(req);
    if (typeof b.key !== 'string' || !b.key || b.key.length > 64) throw new HttpError(400, 'Expected { "key": "<address>" }');
    if (!sec.unlock(b.key)) throw new HttpError(404, 'That address is not locked out');
    events.add({ type: 'lockout_lifted', ip: ctx.ip, detail: b.key });
    return send(res, 200, { ok: true, lockouts: sec.lockouts() });
  }

  // GET /api/activity — recent sign-ins, lockouts, alerts-worthy events (your home network only)
  if (rawPath === '/api/activity' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'The activity log is only shown from your home network');
    return send(res, 200, { events: events.recent(150) });
  }

  // GET /api/options — every setting, grouped, with its current value and where that value came from.
  if (rawPath === '/api/options' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'Settings are only shown from your home network');
    return send(res, 200, options.describe());
  }

  // GET /api/connections — can we actually reach Nginx Proxy Manager and Cloudflare right now?
  // Checked at most once a minute (each one is a real API call), or straight away with ?fresh=1.
  if (rawPath === '/api/connections' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'Connection checks only run from your home network');
    const fresh = new URL(req.url, 'http://localhost').searchParams.get('fresh') === '1';
    return send(res, 200, await connectionStatus(fresh));
  }

  // GET /api/analytics?days=30 — visitor and security history for the dashboard (your home network only).
  // GET /api/analytics/export?days=30 — the same history as a CSV download, one row per day.
  if (rawPath === '/api/analytics' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'The visitor history is only shown from your home network');
    if (!CFG.analytics) return send(res, 200, { enabled: false });
    const days = Number(new URL(req.url, 'http://localhost').searchParams.get('days')) || 30;
    await analytics.flush(); // so what the dashboard shows is also what is on disk
    const out = analytics.summary(days);
    out.recent = await analytics.recent(120, ['login_fail', 'lockout', 'blocked_geo', 'blocked_host', 'blocked_rate', 'blocked_origin', 'blocked_edit']);
    return send(res, 200, out);
  }
  if (rawPath === '/api/analytics/export' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'The visitor history is only shown from your home network');
    if (!CFG.analytics) throw new HttpError(400, 'Visitor history is turned off (ANALYTICS=false)');
    const days = Number(new URL(req.url, 'http://localhost').searchParams.get('days')) || 90;
    const cols = ['day', 'visits', 'uniq', 'lan', 'remote', 'opened', 'loginOk', 'loginFail', 'lockout', 'blocked', 'probes'];
    const body = [cols.join(','), ...analytics.summary(days).series.map((r) => cols.map((c) => r[c]).join(','))].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="server-home-visitors.csv"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(`${body}\n`);
  }

  // GET /api/export — your whole settings.json as a download (no passwords or keys are in it)
  if (rawPath === '/api/export' && m === 'GET') {
    if (!ctx.canEdit) throw new HttpError(403, 'Export is only available from your home network');
    loadSettings();
    const body = JSON.stringify(serializeSettings(), null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="server-home-settings.json"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(body);
  }

  /*
   * More from Docker, home network only:  GET /api/docker/usage · overview · disk · app/<name> · logs/<name>
   * Each part has its own option. The log can hold anything an app prints, so it also needs edit rights.
   */
  if (rawPath.startsWith('/api/docker/') && m === 'GET') {
    if (ctx.remote) throw new HttpError(403, 'Only shown on your home network');
    const { apps } = await getApps();
    const list = (apps || []).map(applySettings);
    const need = (on) => { if (!on) throw new HttpError(403, 'This is turned off under Settings → Docker details'); };
    const usage = () => list.filter((a) => a.state === 'running').map((a) => ({ id: a.id, ...(insights.usageOf(a.id) || { cpu: null, mem: null, rx: null, tx: null }) }));
    if (rawPath === '/api/docker/usage') {
      // Also used to try it out in the Tiles tab before it is saved.
      await insights.refreshUsage(list);
      return send(res, 200, { usage: usage() });
    }
    if (rawPath === '/api/docker/overview') {
      if (CFG.dockerTop) await insights.refreshUsage(list);
      if (CFG.dockerAttention) await insights.refreshProblems(list);
      return send(res, 200, {
        usage: CFG.dockerTop ? usage() : null, memTotal: os.totalmem(),
        attention: CFG.dockerAttention ? insights.problems(list.filter((a) => !a.hidden)) : null,
        activity: CFG.dockerActivity ? insights.activity() : null, disk: CFG.dockerDisk ? insights.disk() : null,
      });
    }
    if (rawPath === '/api/docker/disk') {
      need(CFG.dockerDisk);
      try { return send(res, 200, await insights.diskNow()); } catch (e) { throw new HttpError(502, e.status === 403 ? 'Docker refused it. A socket proxy needs SYSTEM=1.' : e.message); }
    }
    const dm = rawPath.match(/^\/api\/docker\/(app|logs)\/([^/]+)$/);
    if (dm) {
      need(dm[1] === 'app' ? CFG.dockerDetails : CFG.dockerLogs);
      if (dm[1] === 'logs' && !ctx.canEdit) throw new HttpError(403, 'Sign in to see logs');
      let name;
      try { name = decodeURIComponent(dm[2]); } catch { throw new HttpError(400, 'Bad container name'); }
      const target = list.find((a) => a.id === name); // only names Docker just listed go into the request
      if (!target) throw new HttpError(404, `No container named "${name}"`);
      try {
        if (dm[1] === 'logs') return send(res, 200, { log: await insights.logTail(name, 100) });
        return send(res, 200, { ...(await insights.details(name)), id: name, state: target.state, version: target.version, logs: CFG.dockerLogs && ctx.canEdit });
      } catch (e) { throw new HttpError(502, `Docker: ${e.message}`); }
    }
  }

  if (m === 'GET') throw new HttpError(404, 'Not found');

  // POST /api/click { "id": "sonarr" } — the page says someone opened a tile. Sits above the edit gate on
  // purpose: anyone signed in may open an app, including over the internet, and nothing is changed here.
  if (rawPath === '/api/click' && m === 'POST') {
    if (CFG.analytics) {
      const b = await readJson(req);
      const id = typeof b.id === 'string' ? b.id.slice(0, 80) : '';
      if (id) analytics.record({ kind: 'app_open', ip: ctx.ip, country: ctx.ci.country, remote: ctx.remote, detail: id });
    }
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    return res.end();
  }

  if (!ctx.canEdit) {
    if (ctx.remote && !CFG.readOnly) sec.note('edit_blocked', ctx.ci, `${m} ${rawPath}`);
    sec.track('blocked_edit', ctx.ci, { detail: `${m} ${rawPath}`, path: rawPath });
    throw new HttpError(403, ctx.locked
      ? 'The page is locked. Sign in with the password to make changes (and to unlock it again under Settings).'
      : 'Editing is only allowed from your home network (REMOTE_READ_ONLY)');
  }
  loadSettings(); // pick up any hand edits before changing anything

  // POST /api/containers/<name>/start|stop|restart   (LAN only, needs DOCKER_CONTROLS=true)
  const cm = rawPath.match(/^\/api\/containers\/([^/]+)\/(start|stop|restart)$/);
  if (cm && m === 'POST') {
    if (!CFG.dockerControls) throw new HttpError(403, 'Container controls are turned off. Set DOCKER_CONTROLS=true on the container to enable them.');
    let name;
    try { name = decodeURIComponent(cm[1]); } catch { throw new HttpError(400, 'Bad container name'); }
    const action = cm[2];
    cache.at = 0; // look at the current list, not a cached one
    const { apps } = await getApps();
    const target = (apps || []).find((a) => a.id === name);
    if (!target) throw new HttpError(404, `No container named "${name}"`);
    if (target.self) throw new HttpError(400, 'This is the homepage itself; stop or restart it from the Unraid Docker tab.');
    try {
      const r = await dockerRequest(`/containers/${encodeURIComponent(target.id)}/${action}${action === 'start' ? '' : '?t=15'}`, 'POST', 45000);
      events.add({ type: 'container_action', ip: ctx.ip, detail: `${name}: ${action}${r.status === 304 ? ' (nothing to do)' : ''}` });
      sec.track('container_action', ctx.ci, { detail: `${name}: ${action}` });
      console.log(`docker: ${action} ${name} from ${ctx.ip}${r.status === 304 ? ' (already in that state)' : ''}`);
      cache.at = 0;
      await getApps().catch(() => {});
      return send(res, 200, { ok: true, unchanged: r.status === 304 });
    } catch (e) {
      const hint = e.status === 403 || e.status === 405 ? ' Docker refused it. If you use a socket proxy, it must allow POST and the start/stop/restart calls.' : '';
      throw new HttpError(502, `Could not ${action} ${name}: ${e.message}.${hint}`);
    }
  }

  // PUT /api/options { "TITLE": "Home", "GEO_BLOCK": null, ... } — save settings from the Settings page.
  // null on a key forgets what the page set and goes back to the container variable. A secret that is left
  // out keeps whatever is stored; send "" to clear it.
  if (rawPath === '/api/options' && m === 'PUT') {
    const b = await readJson(req);
    const patch = b && typeof b.options === 'object' && b.options ? b.options : b;
    // The lock is undone by signing in, so locking with no login configured would leave no way back.
    if (patch.READ_ONLY === true && !options.bool('AUTH') && patch.AUTH !== true) {
      throw new HttpError(400, 'Turn the login on first. The lock is lifted by signing in, so locking the page while there is no login would leave no way to unlock it.');
    }
    const r = options.set(patch);
    if (r.changed.length) {
      // Rebuild the things that hold a connection, so new addresses and tokens are used straight away.
      if (r.changed.some((k) => k.startsWith('NPM_') || k.startsWith('CLOUDFLARE_') || k === 'HOST_IP')) buildServices();
      if (r.changed.includes('CACHE_SECONDS') || r.changed.includes('DOCKER_HOST') || r.changed.includes('SHOW_SELF')) cache.at = 0;
      // Automatic proxy hosts switched on (or re-scoped): "new containers only" counts from now, and the
      // first check runs straight away rather than at the next interval.
      if ((r.changed.includes('NPM_AUTO_SYNC') || r.changed.includes('NPM_AUTO_SCOPE')) && CFG.npmAutoSync) {
        settings.npmAutoSince = new Date().toISOString();
        await saveSettings();
        npmLastRun = 0;
        setTimeout(npmAutoTick, 1000).unref();
      }
      console.log(`settings changed from ${ctx.ip}: ${r.changed.join(', ')}`);
      sec.note('security_changed', ctx.ci, `Settings changed: ${r.changed.join(', ')}`);
    }
    return send(res, 200, { ok: true, ...r, ...options.describe() });
  }

  // POST /api/npm/plan  -> every candidate and what Nginx Proxy Manager has for it (changes nothing)
  // POST /api/npm/sync  { "ids": ["sonarr", ...] }  -> create those hosts; left out = every missing one that
  //                     is not hidden and not set to "no proxy". Creating one by hand clears its "no proxy".
  if ((rawPath === '/api/npm/plan' || rawPath === '/api/npm/sync') && m === 'POST') {
    const b = await readJson(req);
    npmReady();
    try {
      npmSeen.at = 0; // the internet view re-reads NPM too
      if (rawPath === '/api/npm/plan') return send(res, 200, await npmPlan());
      const items = await npmItems();
      const only = Array.isArray(b.ids) ? new Set(b.ids.filter((x) => typeof x === 'string')) : null;
      // Add all leaves this homepage out (putting it on the internet is a choice of its own): Create still can.
      const pool = only ? items.filter((i) => only.has(i.id)) : items.filter((i) => !i.hidden && !i.off && !i.self);
      const undo = pool.filter((i) => i.off);
      for (const i of undo) delete entryFor(i.id).proxy;
      if (undo.length) await saveSettings();
      const results = await npm.create(pool, null, npmContext(items), remoteDomain());
      const madeNow = results.filter((r) => r.ok);
      if (madeNow.length) events.add({ type: 'npm_created', detail: madeNow.map((r) => r.domain).join(', ') });
      console.log(`npm sync: created ${madeNow.length}, failed ${results.length - madeNow.length} (from ${ctx.ip})`);
      return send(res, 200, { results, ...(await npmPlan()) });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, e.message);
    }
  }

  // POST /api/npm/remove { "ids": ["sonarr"], "hosts": [12] }  -> delete proxy hosts from Nginx Proxy Manager.
  // Only what the preview itself offers: the host that answers for that container's address ("ids") —
  // whether it forwards to the container or somewhere else — or a host under the main domain that no
  // container uses ("hosts"). The page asks for confirmation first, and warns harder for one that points
  // elsewhere. { "all": true } removes every one of those at once, worked out here from a fresh look at NPM
  // rather than from what the page last saw.
  // Each app whose host is removed is set to "never auto-create", so the automatic-creation timer can't
  // quietly put it back. Its "no proxy" choice is left alone, so Create or Add all can make a new one.
  if (rawPath === '/api/npm/remove' && m === 'POST') {
    const b = await readJson(req);
    npmReady();
    const ids = Array.isArray(b.ids) ? b.ids.filter((x) => typeof x === 'string' && VALID_ID.test(x)) : [];
    const hostIds = Array.isArray(b.hosts) ? b.hosts.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    const all = b.all === true;
    if (!all && !ids.length && !hostIds.length) throw new HttpError(400, 'Nothing to remove');
    try {
      const items = await npmItems();
      const p = await npm.plan(items, remoteDomain(), npmContext(items));
      const allowed = new Map();
      for (const r of p.rows) {
        // Remove all never takes this homepage's own host: that would cut off the page you are using.
        if ((r.status === 'exists' || r.status === 'differs') && (all ? !r.self : ids.includes(r.id))) allowed.set(r.hostId, r);
        if ((r.status === 'orphan' || r.status === 'linked') && (all ? !r.self : hostIds.includes(r.hostId))) allowed.set(r.hostId, r);
      }
      if (all && !allowed.size) throw new HttpError(400, 'There are no proxy hosts for your apps to remove.');
      if (!allowed.size) throw new HttpError(400, 'Nothing there can be removed from here: only the proxy host for one of your apps\' addresses, or one under your main domain that no container uses.');
      const results = await npm.remove([...allowed.keys()]);
      npmSeen.at = 0;
      const gone = [];
      for (const x of results) {
        const row = allowed.get(x.hostId);
        Object.assign(x, { id: row.id, domain: row.domain });
        if (!x.ok) continue;
        gone.push(row.elsewhere ? `${row.domain} (was sending to ${row.elsewhere})` : row.domain);
        if (row.status === 'exists' || row.status === 'differs') entryFor(row.id).autoProxy = false;
      }
      if (gone.length) {
        await saveSettings();
        events.add({ type: 'npm_removed', detail: `${all ? 'Remove all: ' : ''}${gone.join(', ')}` });
        console.log(`npm: removed ${gone.length} proxy host(s) from ${ctx.ip}${all ? ' (remove all)' : ''}: ${gone.join(', ')}`);
      }
      return send(res, 200, { results, refused: all ? 0 : ids.length + hostIds.length - allowed.size, ...(await npmPlan()) });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, e.message);
    }
  }

  /*
   * POST /api/npm/rename { "id": "nginxproxymanager", "name": "npm", "host": true }
   *   Gives an app another name in its automatic address (npm.example.com instead of
   *   nginxproxymanager.example.com). A blank name goes back to the container's name. With "host": true and a
   *   proxy host in place for the old address, that host is renamed in Nginx Proxy Manager too (only the one
   *   name changes; everything else about the host stays). Without it, the old host is left alone and shows
   *   up as having no container, ready to remove.
   */
  if (rawPath === '/api/npm/rename' && m === 'POST') {
    const b = await readJson(req);
    if (typeof b.id !== 'string' || !VALID_ID.test(b.id) || typeof b.name !== 'string' || (b.host !== undefined && typeof b.host !== 'boolean')) {
      throw new HttpError(400, 'Expected { "id": "<container>", "name": "<new name or blank>", "host": true|false }');
    }
    if (!settings.apps[b.id]) throw new HttpError(404, 'No such container');
    const name = b.name.trim().toLowerCase().replace(/\.+$/, '');
    if (name && !PROXY_NAME.test(name)) {
      throw new HttpError(400, `"${b.name.trim().slice(0, 70)}" can't be part of an address. Use letters, numbers and dashes only (no dots or spaces), up to 63 characters, not starting or ending with a dash.`);
    }
    const items = await npmItems();
    const it = items.find((x) => x.id === b.id);
    if (!it || it.defaultName === undefined) {
      throw new HttpError(400, 'This app\'s internet address was typed in by hand or set by a label, so it has no automatic name to change. Change it in Edit mode (Remote URL) instead.');
    }
    const keep = name === it.defaultName ? '' : name; // its own container name: nothing to remember
    const to = (() => { try { return new URL(autoRemoteUrl(b.id, keep)).hostname.toLowerCase(); } catch { return ''; } })();
    if (!to) throw new HttpError(400, 'That name makes an address that is too long. Pick a shorter one.');
    const from = it.domain;
    const other = items.find((x) => x.id !== b.id && x.domain === to);
    if (other) throw new HttpError(409, `${to} is already the address of ${other.name}. Pick another name.`);
    let renamed = null;
    if (to !== from && npm.configured) {
      try {
        const have = await npm.hosts();
        const taken = have.get(to);
        const mine = have.get(from);
        const ours = mine && npm.matchOf(it, have) === 'exists';
        if (taken && !(ours && taken.id === mine.id)) {
          throw new HttpError(409, `Nginx Proxy Manager already has a proxy host for ${to} (sending it to ${taken.forward_scheme}://${taken.forward_host}:${taken.forward_port}). Remove it or pick another name.`);
        }
        if (b.host && ours) {
          renamed = await npm.rename(mine.id, from, to);
          npmSeen.at = 0;
        }
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(502, `Nothing was changed: ${e.message}`);
      }
    }
    const e = settings.apps[b.id];
    if (keep) e.proxyName = keep; else delete e.proxyName;
    await saveSettings();
    if (to !== from) {
      const what = `${from} → ${to}${renamed ? ' (proxy host renamed)' : ''}`;
      events.add({ type: 'npm_renamed', detail: what });
      console.log(`npm: ${it.name} renamed ${what} from ${ctx.ip}`);
    }
    const out = { ok: true, from, to, renamedHost: !!renamed, certificate: !!(renamed && renamed.certificate) };
    if (!npm.configured) return send(res, 200, out);
    try { return send(res, 200, { ...out, ...(await npmPlan()) }); } catch (err) { throw new HttpError(502, err.message); }
  }

  // POST /api/npm/proxy { "id": "sonarr", "allow": false, "auto": false }  -> per-app proxy choices:
  //   allow  false = "no proxy": never created for it, not automatically and not by Create or Add all
  //   auto   false = never created automatically; Create and Add all still can
  if (rawPath === '/api/npm/proxy' && m === 'POST') {
    const b = await readJson(req);
    const okBool = (v) => v === undefined || typeof v === 'boolean';
    if (typeof b.id !== 'string' || !VALID_ID.test(b.id) || !okBool(b.allow) || !okBool(b.auto) || (b.allow === undefined && b.auto === undefined)) {
      throw new HttpError(400, 'Expected { "id": "<container>", "allow": true|false } and/or "auto": true|false');
    }
    if (!settings.apps[b.id]) throw new HttpError(404, 'No such container');
    const e = settings.apps[b.id];
    if (b.allow === true) delete e.proxy; else if (b.allow === false) e.proxy = false;
    if (b.auto === true) delete e.autoProxy; else if (b.auto === false) e.autoProxy = false;
    await saveSettings();
    if (!npm.configured) return send(res, 200, { ok: true });
    try { return send(res, 200, await npmPlan()); } catch (e) { throw new HttpError(502, e.message); }
  }

  // POST /api/cloudflare/plan   -> what would be added in Cloudflare (changes nothing)
  // POST /api/cloudflare/apply   { "steps": ["access","tunnel","dns"] }  -> add what is missing (all steps if left out)
  if ((rawPath === '/api/cloudflare/plan' || rawPath === '/api/cloudflare/apply') && m === 'POST') {
    const b = await readJson(req);
    if (!cf.configured) throw new HttpError(400, 'Cloudflare is not set up. Set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_TUNNEL_ID on the container.');
    const domain = remoteDomain();
    if (!domain) throw new HttpError(400, 'Set the Remote domain first (the main domain, e.g. example.com).');
    if (rawPath === '/api/cloudflare/plan') return send(res, 200, await cf.plan(domain));
    const steps = Array.isArray(b.steps) ? b.steps.filter((x) => ['access', 'tunnel', 'dns'].includes(x)) : [];
    const results = await cf.apply(domain, steps);
    const done = results.filter((r) => r.ok && !/^Skipped/.test(r.detail));
    if (done.length) events.add({ type: 'cloudflare_changed', detail: done.map((r) => r.detail).join('; ') });
    console.log(`cloudflare: ${done.length} change(s), ${results.filter((r) => !r.ok).length} failed`);
    return send(res, 200, { results, ...(await cf.plan(domain)) });
  }

  // PUT /api/settings  { "title": "...", "pageLayout": "stacked"|"columns" }  — send either or both.
  // A blank title falls back to the TITLE variable.
  if (rawPath === '/api/settings' && m === 'PUT') {
    const b = await readJson(req);
    if ('title' in b) {
      if (typeof b.title !== 'string') throw new HttpError(400, '"title" must be a string');
      settings.title = b.title.trim().slice(0, 100);
    }
    if ('pageLayout' in b) {
      if (!PAGE_LAYOUTS.includes(b.pageLayout)) throw new HttpError(400, `"pageLayout" must be one of: ${PAGE_LAYOUTS.join(', ')}`);
      settings.pageLayout = b.pageLayout;
    }
    if ('remoteDomain' in b) {
      if (typeof b.remoteDomain !== 'string') throw new HttpError(400, '"remoteDomain" must be a string');
      const d = cleanDomain(b.remoteDomain);
      if (b.remoteDomain.trim() && !d) throw new HttpError(400, 'That doesn\'t look like a domain name (e.g. example.com)');
      settings.remoteDomain = d;
    }
    if (!('title' in b) && !('pageLayout' in b) && !('remoteDomain' in b)) throw new HttpError(400, 'Nothing to change');
    await saveSettings();
    return send(res, 200, { ok: true, title: settings.title || CFG.title, pageLayout: settings.pageLayout });
  }

  // POST /api/uptime/check — check every remote address now
  if (rawPath === '/api/uptime/check' && m === 'POST') {
    if (!CFG.uptimeChecks) throw new HttpError(400, 'Uptime checks are turned off (UPTIME_CHECKS=false)');
    await uptime.checkAll();
    return send(res, 200, { ok: true });
  }

  // PUT /api/notify  { "events": ["lockout", ...] }  — which events send an alert.   POST /api/notify/test  — send a test alert
  if (rawPath === '/api/notify' && m === 'PUT') {
    const b = await readJson(req);
    if (!Array.isArray(b.events)) throw new HttpError(400, '"events" must be a list');
    const known = new Set(notify.catalog.map((c) => c.id));
    settings.notifyEvents = [...new Set(b.events.filter((x) => typeof x === 'string' && known.has(x)))];
    await saveSettings();
    return send(res, 200, { ok: true, chosen: notify.chosen() });
  }
  // POST /api/notify/test  { "channel": "email" }  — one channel, or all of them when no channel is given
  if (rawPath === '/api/notify/test' && m === 'POST') {
    const body = await readJson(req).catch(() => ({}));
    const only = typeof body.channel === 'string' && body.channel ? body.channel.slice(0, 20) : '';
    if (!only && !notify.channels().length) throw new HttpError(400, 'No alert channel is set up yet. Fill one in under Settings → Alerts.');
    const r = await notify.test(only);
    return send(res, 200, { results: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.ok ? 'sent' : `failed (${v.error || v.status})`])) });
  }

  // PUT /api/theme  { "active": "nord", "mode": "auto"|"light"|"dark" }  — pick the theme / default mode for visitors
  if (rawPath === '/api/theme' && m === 'PUT') {
    const b = await readJson(req);
    if ('active' in b) {
      if (typeof b.active !== 'string' || (b.active !== '' && !THEME_ID.test(b.active))) throw new HttpError(400, 'Bad theme id');
      settings.theme = b.active === 'default' ? '' : b.active;
    }
    if ('mode' in b) {
      if (!MODES.includes(b.mode)) throw new HttpError(400, `"mode" must be one of: ${MODES.join(', ')}`);
      settings.mode = b.mode;
    }
    if (!('active' in b) && !('mode' in b)) throw new HttpError(400, 'Nothing to change');
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  // PUT /api/tiles  { "arrange": "above", "iconSize": 72, ... }  — how tiles look; anything left out is the default
  if (rawPath === '/api/tiles' && m === 'PUT') {
    const b = await readJson(req);
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Expected an object');
    settings.tiles = cleanTiles(b, true);
    await saveSettings();
    return send(res, 200, { ok: true, tiles: settings.tiles });
  }

  // POST /api/themes  { name, light, dark, common }  — create a custom theme
  if (rawPath === '/api/themes' && m === 'POST') {
    if (settings.themes.length >= MAX_THEMES) throw new HttpError(400, `Up to ${MAX_THEMES} custom themes`);
    const t = { id: `t_${crypto.randomBytes(5).toString('hex')}`, ...cleanTheme(await readJson(req)) };
    settings.themes.push(t);
    await saveSettings();
    return send(res, 201, { ok: true, id: t.id });
  }

  // PUT /api/themes/:id  — replace a custom theme.   DELETE /api/themes/:id  — remove it
  const themeMatch = rawPath.match(/^\/api\/themes\/([^/]+)$/);
  if (themeMatch) {
    const id = decodeURIComponent(themeMatch[1]);
    const i = settings.themes.findIndex((t) => t.id === id);
    if (i === -1) throw new HttpError(404, 'Theme not found');
    if (m === 'PUT') {
      settings.themes[i] = { id, ...cleanTheme(await readJson(req)) };
      await saveSettings();
      return send(res, 200, { ok: true });
    }
    if (m === 'DELETE') {
      settings.themes.splice(i, 1);
      if (settings.theme === id) settings.theme = '';
      await saveSettings();
      return send(res, 200, { ok: true });
    }
  }

  // POST /api/icons  (raw image bytes, up to 512 KB)  — a custom tile icon, stored in /config/icons, returns { url }
  if (rawPath === '/api/icons' && m === 'POST') {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|webp|gif)$/.test(ct)) throw new HttpError(415, 'Upload a PNG, JPEG, WebP or GIF image');
    const buf = await readBody(req, MAX_ICON);
    const ext = imageExt(buf);
    if (!ext) throw new HttpError(400, 'That file is not a valid PNG, JPEG, WebP or GIF image');
    const file = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    await fsp.mkdir(path.join(CFG.configDir, 'icons'), { recursive: true });
    await fsp.writeFile(path.join(CFG.configDir, 'icons', file), buf);
    return send(res, 201, { ok: true, url: `icons/${file}` });
  }

  // Pages (tabs). Nothing is shown until there are two or more. The first page is where unassigned groups live.
  //   POST /api/pages {name} · POST /api/pages/rename {from,to} · POST /api/pages/delete {name} · PUT /api/groups/page {name, page}
  if (rawPath === '/api/pages' && m === 'POST') {
    const name = cleanGroupName((await readJson(req)).name).slice(0, PAGE_NAME_MAX);
    if (!name) throw new HttpError(400, 'A page needs a name');
    if (settings.pages.includes(name)) throw new HttpError(400, 'There is already a page with that name');
    if (settings.pages.length >= MAX_PAGES) throw new HttpError(400, `At most ${MAX_PAGES} pages`);
    settings.pages = settings.pages.length ? [...settings.pages, name] : ['Home', name];
    await saveSettings();
    return send(res, 201, { ok: true, name });
  }
  if (rawPath === '/api/pages/rename' && m === 'POST') {
    const b = await readJson(req);
    const from = cleanGroupName(b.from), to = cleanGroupName(b.to).slice(0, PAGE_NAME_MAX);
    const i = settings.pages.indexOf(from);
    if (i === -1) throw new HttpError(404, 'No such page');
    if (!to) throw new HttpError(400, 'A page needs a name');
    if (to !== from && settings.pages.includes(to)) throw new HttpError(400, 'There is already a page with that name');
    settings.pages[i] = to;
    for (const [g, p] of Object.entries(settings.groupPages)) if (p === from) settings.groupPages[g] = to;
    await saveSettings();
    return send(res, 200, { ok: true });
  }
  if (rawPath === '/api/pages/delete' && m === 'POST') {
    const name = cleanGroupName((await readJson(req)).name);
    const i = settings.pages.indexOf(name);
    if (i === -1) throw new HttpError(404, 'No such page');
    // Its groups move to the first page (or, if the first page was deleted, to the page that becomes first).
    const rest = settings.pages.filter((p) => p !== name);
    for (const [g, p] of Object.entries(settings.groupPages)) if (p === name) delete settings.groupPages[g];
    settings.pages = rest.length > 1 ? rest : [];
    settings.groupPages = cleanGroupPages(settings.groupPages, settings.pages);
    await saveSettings();
    return send(res, 200, { ok: true });
  }
  if (rawPath === '/api/groups/page' && m === 'PUT') {
    const b = await readJson(req);
    const name = requireGroupName(b.name);
    if (!settings.pages.length) throw new HttpError(400, 'Add a page first');
    const page = cleanGroupName(b.page);
    if (!settings.pages.includes(page)) throw new HttpError(400, 'No such page');
    if (page === settings.pages[0]) delete settings.groupPages[name]; else settings.groupPages[name] = page;
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  // GET-style export lives above (it is a download). POST /api/import { settings: {...} } replaces everything, after backing up.
  if (rawPath === '/api/import' && m === 'POST') {
    // Same content-type rule as readJson: a cross-site form post can't set this, so it can't reach here.
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Content-Type must be application/json');
    const raw = await readBody(req, 4 * 1024 * 1024);
    let parsed;
    try { parsed = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'That file is not valid JSON'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('apps' in parsed || 'links' in parsed || 'groups' in parsed || 'themes' in parsed)) {
      throw new HttpError(400, 'That does not look like a Server Home settings file');
    }
    if (settingsError) throw new HttpError(503, `Not importing: settings.json has an error (${settingsError}). Fix or delete the file first.`);
    const next = normalizeSettings(parsed);
    try { await fsp.copyFile(SETTINGS_FILE, `${SETTINGS_FILE}.bak`); } catch { /* nothing to back up yet */ }
    settings = next;
    await saveSettings();
    cache.at = 0;
    return send(res, 200, { ok: true, apps: Object.keys(next.apps).length, links: next.links.length, groups: next.groups.length, themes: next.themes.length });
  }

  // POST /api/backgrounds  (raw image bytes)  — stored in /config/backgrounds, returns { url }
  if (rawPath === '/api/backgrounds' && m === 'POST') {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|webp|gif)$/.test(ct)) throw new HttpError(415, 'Upload a PNG, JPEG, WebP or GIF image');
    const buf = await readBody(req, MAX_UPLOAD);
    const ext = imageExt(buf);
    if (!ext) throw new HttpError(400, 'That file is not a valid PNG, JPEG, WebP or GIF image');
    const file = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    await fsp.mkdir(path.join(CFG.configDir, 'backgrounds'), { recursive: true });
    await fsp.writeFile(path.join(CFG.configDir, 'backgrounds', file), buf);
    return send(res, 201, { ok: true, url: `backgrounds/${file}` });
  }

  // PUT /api/groups/positions  { "positions": { "Media": {x,y,w}, "Old": null } }  — "free" layout; null forgets a position
  if (rawPath === '/api/groups/positions' && m === 'PUT') {
    const b = await readJson(req);
    if (!b.positions || typeof b.positions !== 'object') throw new HttpError(400, '"positions" must be an object');
    for (const [g, p] of Object.entries(b.positions)) {
      const name = requireGroupName(g);
      if (p === null) { delete settings.positions[name]; continue; }
      const pos = cleanPos(p);
      if (!pos) throw new HttpError(400, `Bad position for “${name}” (need numbers x, y, w)`);
      settings.positions[name] = pos;
    }
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  // PUT /api/groups/layout  { "name": "Media", "layout": "grid"|"list"|"row"|"compact" }
  if (rawPath === '/api/groups/layout' && m === 'PUT') {
    const b = await readJson(req);
    const name = requireGroupName(b.name);
    if (!GROUP_LAYOUTS.includes(b.layout)) throw new HttpError(400, `"layout" must be one of: ${GROUP_LAYOUTS.join(', ')}`);
    if (b.layout === 'grid') delete settings.layouts[name]; else settings.layouts[name] = b.layout;
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  // POST /api/groups  { "name": "Media" }  — create a (possibly empty) group at the end
  if (rawPath === '/api/groups' && m === 'POST') {
    const b = await readJson(req);
    const name = requireGroupName(b.name);
    // The page it was added from. One that is already there stays on its own page.
    const page = b.page === undefined || !settings.pages.length ? '' : cleanGroupName(b.page);
    if (page && !settings.pages.includes(page)) throw new HttpError(400, 'No such page');
    // Pin the current order first so the new group lands at the end, not sorted in.
    const current = (await buildPayload()).groups;
    const isNew = !current.includes(name);
    if (!settings.groups.includes(name)) settings.groups = uniqueGroups([...current, name]);
    if (isNew) { if (page && page !== settings.pages[0]) settings.groupPages[name] = page; else delete settings.groupPages[name]; }
    await saveSettings();
    return send(res, 201, { ok: true, name, isNew, page: settings.groupPages[name] || settings.pages[0] || '' });
  }

  // PUT /api/bookmarks/order  { "order": ["@home", "unraid", "plex", ...], "folders": [{ id, name, items }] }
  // — the bookmark order ([] = A to Z) and, when sent along, your own folders. Saved together, since moving a
  // bookmark into a folder changes both.
  if (rawPath === '/api/bookmarks/order' && m === 'PUT') {
    const b = await readJson(req);
    if (!Array.isArray(b.order)) throw new HttpError(400, '"order" must be a list of app ids');
    let folders = settings.bookmarkFolders;
    if ('folders' in b) {
      if (!Array.isArray(b.folders)) throw new HttpError(400, '"folders" must be a list of folders');
      if (b.folders.length > 50) throw new HttpError(400, 'That is more than 50 folders');
      folders = cleanBookmarkFolders(b.folders);
      if (folders.length !== b.folders.length) throw new HttpError(400, 'Each folder needs a name of its own');
    }
    settings.bookmarkFolders = folders;
    settings.bookmarkOrder = cleanBookmarkOrder(b.order).filter((id) => !BM_FOLDER_ID.test(id) || folders.some((f) => f.id === id));
    await saveSettings();
    return send(res, 200, { ok: true, order: settings.bookmarkOrder, folders });
  }

  // PUT /api/groups  { "order": ["Media", "Downloads", ...] }  — reorder
  if (rawPath === '/api/groups' && m === 'PUT') {
    const b = await readJson(req);
    if (!Array.isArray(b.order)) throw new HttpError(400, '"order" must be a list of group names');
    settings.groups = uniqueGroups(b.order);
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  // POST /api/groups/rename  { "from": "Apps", "to": "Media" }  — renaming onto an existing group merges them
  if (rawPath === '/api/groups/rename' && m === 'POST') {
    const b = await readJson(req);
    const from = requireGroupName(b.from, '"from"');
    const to = requireGroupName(b.to, 'New name');
    if (from !== to) {
      moveGroupMembers(from, to);
      const i = settings.groups.indexOf(from);
      if (i !== -1) settings.groups[i] = to;
      settings.groups = uniqueGroups(settings.groups);
      // The group keeps its layout under the new name (if merging into an existing group, that group's layout wins).
      if (settings.layouts[from]) {
        if (!settings.layouts[to]) settings.layouts[to] = settings.layouts[from];
        delete settings.layouts[from];
      }
      if (settings.positions[from]) {
        if (!settings.positions[to]) settings.positions[to] = settings.positions[from];
        delete settings.positions[from];
      }
      if (settings.groupPages[from]) {
        if (!settings.groupPages[to]) settings.groupPages[to] = settings.groupPages[from];
        delete settings.groupPages[from];
      }
      await saveSettings();
    }
    return send(res, 200, { ok: true });
  }

  // POST /api/groups/delete  { "name": "Old", "moveTo": "Apps" }  — anything in it moves to moveTo
  if (rawPath === '/api/groups/delete' && m === 'POST') {
    const b = await readJson(req);
    const name = requireGroupName(b.name);
    const moveTo = cleanGroupName(b.moveTo) || DEFAULT_GROUP;
    if (moveTo === name && groupsInUse().has(name)) {
      throw new HttpError(400, `“${name}” isn't empty. Pick another group to move its items to.`);
    }
    moveGroupMembers(name, moveTo);
    settings.groups = settings.groups.filter((g) => g !== name);
    delete settings.layouts[name];
    delete settings.positions[name];
    delete settings.groupPages[name];
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  // PUT /api/move  { "kind": "app"|"link", "id": "...", "group": "..." }  — move one tile, or several with { "items": [{kind, id}, …], "group" }
  if (rawPath === '/api/move' && m === 'PUT') {
    const b = await readJson(req);
    const group = requireGroupName(b.group);
    const items = 'items' in b ? b.items : [b];
    if (!Array.isArray(items) || !items.length || items.length > 500) throw new HttpError(400, '"items" must be a list of tiles');
    // Everything is checked before anything moves, so a bad entry can't leave the job half done.
    const moves = items.map((t) => {
      const id = t && typeof t.id === 'string' ? t.id : '';
      if (t && t.kind === 'app') {
        if (!VALID_ID.test(id)) throw new HttpError(400, 'Bad container name');
        return () => setAppGroup(entryFor(id), group);
      }
      if (t && t.kind === 'link' && id === 'unraid') return () => { settings.unraidGroup = group === UNRAID_GROUP ? '' : group; };
      if (t && t.kind === 'link') {
        const l = settings.links.find((x) => x.id === id);
        if (!l) throw new HttpError(404, 'Link not found');
        return () => { l.group = group; };
      }
      throw new HttpError(400, '"kind" must be "app" or "link"');
    });
    for (const go of moves) go();
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  let match = rawPath.match(/^\/api\/apps\/([^/]+)(\/hidden|\/pinned)?$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    if (!VALID_ID.test(id)) throw new HttpError(400, 'Bad container name');

    // PUT /api/apps/:id/hidden  { "hidden": true|false }  — remove from / restore to the homepage
    if (match[2] === '/hidden') {
      if (m !== 'PUT') throw new HttpError(405, 'Method not allowed');
      const body = await readJson(req);
      if (typeof body.hidden !== 'boolean') throw new HttpError(400, '"hidden" must be true or false');
      entryFor(id).hidden = body.hidden;
      await saveSettings();
      return send(res, 200, { ok: true });
    }
    // PUT /api/apps/:id/pinned  { "pinned": true|false }  — show in the Pinned row at the top
    if (match[2] === '/pinned') {
      if (m !== 'PUT') throw new HttpError(405, 'Method not allowed');
      const body = await readJson(req);
      if (typeof body.pinned !== 'boolean') throw new HttpError(400, '"pinned" must be true or false');
      const e = entryFor(id);
      if (body.pinned) e.pinned = true; else delete e.pinned;
      await saveSettings();
      return send(res, 200, { ok: true });
    }
    // PUT /api/apps/:id  — replace your customisations (blank fields = use detected)
    if (m === 'PUT') {
      const clean = cleanEntry(await readJson(req));
      const e = entryFor(id);
      e.custom = pickStrings(clean, EDITABLE);
      if (typeof clean.hidden === 'boolean') e.hidden = clean.hidden;
      if (typeof clean.pinned === 'boolean') { if (clean.pinned) e.pinned = true; else delete e.pinned; }
      await saveSettings();
      return send(res, 200, { ok: true });
    }
    // DELETE /api/apps/:id  — forget everything about it. A container that still exists
    // is re-detected fresh on the next scan, so this doubles as "reset to defaults".
    if (m === 'DELETE') {
      delete settings.apps[id];
      cache.at = 0; // re-scan on next request so a still-present container is re-recorded
      await saveSettings();
      return send(res, 200, { ok: true });
    }
  }

  if (rawPath === '/api/links' && m === 'POST') {
    const entry = { id: crypto.randomUUID(), ...cleanEntry(await readJson(req), { requireName: true, requireUrl: true }) };
    settings.links.push(entry);
    await saveSettings();
    return send(res, 201, entry);
  }

  // PUT /api/links/:id/pinned  { "pinned": true|false }
  match = rawPath.match(/^\/api\/links\/([^/]+)\/pinned$/);
  if (match && m === 'PUT') {
    const l = settings.links.find((x) => x.id === decodeURIComponent(match[1]));
    if (!l) throw new HttpError(404, 'Link not found');
    const body = await readJson(req);
    if (typeof body.pinned !== 'boolean') throw new HttpError(400, '"pinned" must be true or false');
    if (body.pinned) l.pinned = true; else delete l.pinned;
    await saveSettings();
    return send(res, 200, { ok: true });
  }

  match = rawPath.match(/^\/api\/links\/([^/]+)$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const i = settings.links.findIndex((l) => l.id === id);
    if (i === -1) throw new HttpError(404, 'Link not found');
    if (m === 'PUT') {
      settings.links[i] = { id, ...cleanEntry(await readJson(req), { requireName: true, requireUrl: true }) };
      await saveSettings();
      return send(res, 200, settings.links[i]);
    }
    if (m === 'DELETE') {
      settings.links.splice(i, 1);
      await saveSettings();
      return send(res, 200, { ok: true });
    }
  }
  throw new HttpError(404, 'Not found');
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

/*
 * A request for a path this app doesn't have. Nearly always a scanner trying /wp-login.php, /.env,
 * /.git/config and friends, which is worth knowing about; a few paths that browsers and apps ask for by
 * habit are ignored so the list stays signal rather than noise.
 */
const BORING_404 = new Set(['/favicon.ico', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/robots.txt', '/browserconfig.xml', '/sitemap.xml']);
const BORING_404_PREFIX = ['/icons/', '/backgrounds/', '/pwa/', '/.well-known/'];

function probed(req, ctx, p) {
  if (!ctx || BORING_404.has(p) || BORING_404_PREFIX.some((x) => p.startsWith(x))) return;
  analytics.record({
    kind: 'probe', ip: ctx.ip, country: ctx.ci.country, remote: ctx.remote,
    agent: req.headers['user-agent'], path: p,
  });
}

/*
 * The Unraid Home Bookmarks browser extension (extension/ in the repository, copied into the image), built
 * once, the first time it's asked for. Same login rules as the page.
 *   .zip  Chrome, Edge, Brave: one folder inside, the one "Load unpacked" wants (manifest.json)
 *   .xpi  Firefox: the files at the top, with manifest.firefox.json as its manifest. Unsigned, so it installs
 *         in Firefox Developer Edition, Nightly, ESR or unbranded builds with signing turned off, and in
 *         browsers like LibreWolf; any Firefox can load it temporarily from about:debugging.
 */
const EXTENSION_DIR = path.join(__dirname, '..', 'extension');
const EXTENSION_FILES = {
  '/downloads/unraid-home-bookmarks.zip': {
    type: 'application/zip', name: 'unraid-home-bookmarks.zip',
    build: () => zipDirectory(EXTENSION_DIR, 'unraid-home-bookmarks', { exclude: ['manifest.firefox.json'] }),
  },
  '/downloads/unraid-home-bookmarks.xpi': {
    // Served inline: Firefox then offers to install it straight away (after you allow this site to).
    type: 'application/x-xpinstall', name: 'unraid-home-bookmarks.xpi', inline: true,
    build: () => zipDirectory(EXTENSION_DIR, '', { exclude: ['manifest.json'], rename: { 'manifest.firefox.json': 'manifest.json' } }),
  },
};
const extensionBuilt = {};
function extensionAvailable() {
  try { return fs.statSync(path.join(EXTENSION_DIR, 'manifest.json')).isFile(); } catch { return false; }
}
// The version of the extension this image carries ('' if it carries none).
const EXT_VERSION = (() => { try { return String(JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8')).version || ''); } catch { return ''; } })();
// 1.2.0 vs 1.10.0, number by number: < 0, 0 or > 0.
function compareVersions(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}

/*
 * Installed extensions, as they report themselves when they sync (?ext=1.2.0&browser=firefox on
 * /api/bookmarks): one entry per browser and address, so the page can say when one is out of date.
 * Kept in memory only: each install syncs every few minutes, so the list fills again soon after a restart.
 */
const extensionsSeen = new Map();
function noteExtension(query, ip) {
  const version = String(query.get('ext') || '');
  const browser = String(query.get('browser') || '');
  if (!/^\d{1,4}(\.\d{1,4}){0,3}$/.test(version) || !['chrome', 'firefox'].includes(browser)) return;
  const key = `${browser}|${ip}`;
  extensionsSeen.delete(key);
  extensionsSeen.set(key, { browser, version, ip: String(ip || ''), at: Date.now() });
  while (extensionsSeen.size > 50) extensionsSeen.delete(extensionsSeen.keys().next().value);
}
// Installs seen in the last two weeks that are older than the extension this image carries.
function extensionUpdates() {
  if (!EXT_VERSION) return [];
  const since = Date.now() - 14 * 86400e3;
  return [...extensionsSeen.values()].filter((e) => e.at >= since && compareVersions(e.version, EXT_VERSION) < 0)
    .map((e) => ({ browser: e.browser, version: e.version, ip: e.ip, at: new Date(e.at).toISOString() }));
}
function serveExtension(req, res, rawPath) {
  if (!extensionAvailable()) throw new HttpError(404, 'The bookmarks extension is not included in this build');
  const f = EXTENSION_FILES[rawPath];
  if (!extensionBuilt[rawPath]) extensionBuilt[rawPath] = f.build();
  const body = extensionBuilt[rawPath];
  res.writeHead(200, {
    'Content-Type': f.type,
    'Content-Disposition': `${f.inline ? 'inline' : 'attachment'}; filename="${f.name}"`,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function serveStatic(req, res, rawPath, ctx) {
  let p;
  try { p = decodeURIComponent(rawPath); } catch { throw new HttpError(400, 'Bad path'); }
  if (p === '/') p = '/index.html';
  if (p === '/login') p = '/login.html';
  // One "visit" per page load. Scripts, styles, icons and the page's own polling aren't counted, so the
  // number means people opening the page rather than requests.
  if (req.method === 'GET' && (p === '/index.html' || p === '/login.html') && ctx) {
    analytics.record({
      kind: 'visit', ip: ctx.ip, country: ctx.ci.country, remote: ctx.remote,
      agent: req.headers['user-agent'], path: p === '/login.html' ? '/login' : '/',
      detail: ctx.authed ? '' : 'not signed in',
    });
  }
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found');
  let data;
  try { data = await fsp.readFile(file); } catch { probed(req, ctx, p); throw new HttpError(404, 'Not found'); }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// Custom tile icons live in /config/icons; only exact generated file names are served.
async function serveIcon(req, res, rawPath) {
  const name = rawPath.slice('/icons/'.length);
  if (!ICON_UPLOAD.test(`icons/${name}`)) throw new HttpError(404, 'Not found');
  let data;
  try { data = await fsp.readFile(path.join(CFG.configDir, 'icons', name)); } catch { throw new HttpError(404, 'Not found'); }
  const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  res.writeHead(200, { 'Content-Type': types[name.split('.').pop()], 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// Uploaded background images live in /config/backgrounds; only exact generated file names are served.
async function serveBackground(req, res, rawPath) {
  const name = rawPath.slice('/backgrounds/'.length);
  if (!BG_UPLOAD.test(`backgrounds/${name}`)) throw new HttpError(404, 'Not found');
  let data;
  try { data = await fsp.readFile(path.join(CFG.configDir, 'backgrounds', name)); } catch { throw new HttpError(404, 'Not found'); }
  const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  res.writeHead(200, {
    'Content-Type': types[name.split('.').pop()],
    'Cache-Control': 'public, max-age=31536000, immutable', // the file name is a hash of its contents
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer({ maxHeaderSize: 16384 }, async (req, res) => {
  try {
    const rawPath = new URL(req.url, 'http://localhost').pathname;
    const ctx = sec.gate(req, res, rawPath);
    if (!ctx) return; // already answered (blocked, login needed, rate limited ...)
    if (rawPath.startsWith('/api/')) await handleApi(req, res, rawPath, ctx);
    else if ((req.method === 'GET' || req.method === 'HEAD') && rawPath.startsWith('/backgrounds/')) await serveBackground(req, res, rawPath);
    else if ((req.method === 'GET' || req.method === 'HEAD') && rawPath.startsWith('/icons/')) await serveIcon(req, res, rawPath);
    else if ((req.method === 'GET' || req.method === 'HEAD') && EXTENSION_FILES[rawPath]) serveExtension(req, res, rawPath);
    else if (req.method === 'GET' || req.method === 'HEAD') await serveStatic(req, res, rawPath, ctx);
    else throw new HttpError(405, 'Method not allowed');
  } catch (e) {
    const code = e.status || 500;
    if (code === 500) console.error(e);
    if (!res.headersSent) send(res, code, { error: e.message });
  }
});

server.headersTimeout = 15000;
server.requestTimeout = 120000;   // room for an 8 MB background upload on a slow link
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 60;

loadSettings();
analytics.start();
sec.init().then(() => server.listen(CFG.port, () => {
  console.log(`security: ${JSON.stringify(sec.summary())}`);
  console.log(`unraid-home listening on :${CFG.port} (docker: ${CFG.dockerHost}, config: ${SETTINGS_FILE})`);
  getApps().then((c) => {
    if (c.error) console.error(`Docker scan failed: ${c.error}`);
    else console.log(`Found ${c.apps.length} containers`);
  });
  if (CFG.uptimeChecks) uptime.start();
  if (npm.configured && CFG.npmAutoSync) {
    console.log(`npm sync: automatic, every ${CFG.npmSyncMinutes} min, ${CFG.npmAutoScope === 'all' ? 'every app with a web page' : 'new containers only'} (${npm.displayUrl})`);
  }
  // The server's public address, for the internet view's "probably at home" guess. Every 30 minutes.
  setTimeout(refreshPublicIp, 5000).unref();
  setInterval(refreshPublicIp, 30 * 60e3).unref();
  // Ticks every minute whether or not automatic creation is on, so it can be switched on from the page.
  setTimeout(npmAutoTick, 20000).unref();
  setInterval(npmAutoTick, 60e3).unref();
})).catch((e) => { console.error('Could not start the security layer:', e); process.exit(1); });

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { analytics.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); });
}
