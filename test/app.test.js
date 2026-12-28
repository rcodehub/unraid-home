'use strict';
// Dependency-free end-to-end tests: starts the mock Docker / NPM / Cloudflare APIs and the real server, then
// drives it over HTTP.   Run with:  npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const totp = require('../src/totp');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-test-'));
const SOCK = path.join(tmp, 'docker.sock');
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(file, env) {
  const p = spawn(process.execPath, [path.join(root, file)], { env: { ...process.env, ...env }, stdio: 'ignore' });
  procs.push(p);
  return p;
}
async function waitFor(url) {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ } await sleep(100); }
  throw new Error(`${url} did not start`);
}
test.after(() => { procs.forEach((p) => p.kill()); fs.rmSync(tmp, { recursive: true, force: true }); });

const PW = 'correct horse battery staple';
const ports = { open: 18601, auth: 18602, tfa: 18603 };
const base = (k) => `http://127.0.0.1:${ports[k]}`;

function client(origin) {
  let cookie = '';
  const call = async function call(method, url, body, headers = {}) {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    let data = body;
    if (body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body)) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const r = await fetch(origin + url, { method, headers: h, body: data, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  call.cookie = () => cookie;
  return call;
}

// Re-sign a session cookie with its last-used time moved back, so an idle timeout can be tested without
// waiting. The signing key is the one the server generated in /config, so this is a genuine session.
function ageCookie(cookie, dir, ms) {
  const key = Buffer.from(fs.readFileSync(path.join(dir, 'session.key'), 'utf8').trim(), 'base64');
  const [body] = cookie.slice(cookie.indexOf('=') + 1).split('.');
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  claims.rf -= ms;
  const next = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `uh_session=${next}.${crypto.createHmac('sha256', key).update(next).digest('base64url')}`;
}

test('start everything', async () => {
  start('dev/mock-docker.js', { MOCK_SOCK: SOCK });
  start('dev/mock-npm.js', { NPM_MOCK_PORT: '18605' });
  start('dev/mock-cloudflare.js', { CF_MOCK_PORT: '18606' });
  await sleep(500);
  const common = { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', HOST_IP: '192.168.5.105' };
  start('src/server.js', { ...common, PORT: String(ports.open), AUTH: 'off', CONFIG_DIR: path.join(tmp, 'open'), REMOTE_DOMAIN: 'example.com',
    NPM_URL: 'http://127.0.0.1:18605', NPM_USER: 'admin@example.com', NPM_PASSWORD: 'changeme',
    CLOUDFLARE_API_BASE: 'http://127.0.0.1:18606/client/v4', CLOUDFLARE_API_TOKEN: 'testtoken', CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_TUNNEL_ID: 't1' });
  start('src/server.js', { ...common, PORT: String(ports.auth), PASSWORD: PW, REQUIRE_LOGIN_LAN: 'true', CONFIG_DIR: path.join(tmp, 'auth'), NOTIFY_WEBHOOK_URL: 'http://127.0.0.1:18607/hook' });
  await waitFor(`${base('open')}/api/health`);
  start('src/server.js', { ...common, PORT: String(ports.tfa), PASSWORD: PW, REQUIRE_LOGIN_LAN: 'true', CONFIG_DIR: path.join(tmp, 'tfa') });
  await waitFor(`${base('auth')}/api/health`);
  await waitFor(`${base('tfa')}/api/health`);
});

test('containers are discovered and the page loads', async () => {
  const c = client(base('open'));
  const home = (await c('GET', '/api/home')).json;
  assert.ok(home.apps.length >= 3);
  assert.ok(home.apps.find((a) => a.id === 'plex'));
  assert.deepEqual(home.clock, { style: 'digital', face: 'ticks', h24: false, seconds: false, date: 'short' });
  const page = await c('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
});

test('the login page and its own files load before signing in; the rest of the app does not', async () => {
  const c = client(base('auth'));
  for (const p of ['/login', '/js/login.js', '/js/theme.js', '/css/style.css', '/favicon.svg', '/manifest.webmanifest', '/sw.js', '/pwa/icon-192.png']) {
    assert.equal((await c('GET', p)).status, 200, `${p} should load before sign-in`);
  }
  assert.match((await c('GET', '/css/style.css')).headers.get('content-type'), /^text\/css/);
  assert.match((await c('GET', '/js/login.js')).headers.get('content-type'), /^text\/javascript/);
  for (const p of ['/js/app.js', '/js/settings-ui.js', '/js/clock.js', '/api/home']) {
    assert.notEqual((await c('GET', p)).status, 200, `${p} should need a sign-in`);
  }
  // The redirect to the login page lands on the login page from any folder, rather than looping.
  for (const [p, to] of [['/', 'login'], ['/index.html', 'login'], ['/js/app.js', '../login'], ['/css/nope.css', '../login'], ['/a/b/c', '../../login']]) {
    const r = await c('GET', p);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.get('location'), to, p);
    assert.equal(new URL(to, `http://x${p}`).pathname, '/login', `${p} -> ${to}`);
  }
  // Every script and stylesheet the two pages ask for actually exists.
  const open = client(base('open'));
  for (const page of ['/', '/login']) {
    const html = (await open('GET', page)).text;
    for (const [, ref] of html.matchAll(/(?:src|href)="([^":]+\.(?:js|css|svg|webmanifest|png))"/g)) {
      assert.equal((await open('GET', `/${ref}`)).status, 200, `${page} refers to ${ref}`);
    }
  }
});

test('pages, pinning, group assignment', async () => {
  const c = client(base('open'));
  assert.equal((await c('POST', '/api/pages', { name: 'Media' })).status, 201);
  assert.equal((await c('POST', '/api/pages', { name: 'Media' })).status, 400);
  const home = (await c('GET', '/api/home')).json;
  assert.deepEqual(home.pages, ['Home', 'Media']);
  const g = home.apps[0].group;
  assert.equal((await c('PUT', '/api/groups/page', { name: g, page: 'Nope' })).status, 400);
  assert.equal((await c('PUT', '/api/groups/page', { name: g, page: 'Media' })).status, 200);
  assert.equal((await c('PUT', `/api/apps/${home.apps[0].id}/pinned`, { pinned: true })).status, 200);
  const after = (await c('GET', '/api/home')).json;
  assert.equal(after.groupPages[g], 'Media');
  assert.equal(after.apps[0].pinned, true);
  // A group added while looking at a page lands on that page; one that exists already isn't moved.
  assert.deepEqual((await c('POST', '/api/groups', { name: 'New here', page: 'Media' })).json, { ok: true, name: 'New here', isNew: true, page: 'Media' });
  assert.equal((await c('POST', '/api/groups', { name: 'New here', page: 'Home' })).json.page, 'Media');
  assert.equal((await c('POST', '/api/groups', { name: 'First page', page: 'Home' })).json.page, 'Home');
  assert.equal((await c('POST', '/api/groups', { name: 'Lost', page: 'Nope' })).status, 400);
  const pages = (await c('GET', '/api/home')).json;
  assert.equal(pages.groupPages['New here'], 'Media');
  assert.equal(pages.groupPages['First page'], undefined);
  assert.equal(pages.groups.includes('Lost'), false);
  // Several tiles at once, all or none.
  const two = pages.apps.slice(1, 3).map((a) => ({ kind: 'app', id: a.id })), was = pages.apps.slice(1, 3).map((a) => a.group);
  const groupsNow = async () => { const h = (await c('GET', '/api/home')).json; return two.map((t) => h.apps.find((a) => a.id === t.id).group); };
  assert.equal((await c('PUT', '/api/move', { items: [...two, { kind: 'link', id: 'nope' }], group: 'New here' })).status, 404);
  assert.deepEqual(await groupsNow(), was);
  assert.equal((await c('PUT', '/api/move', { items: [], group: 'New here' })).status, 400);
  assert.equal((await c('PUT', '/api/move', { items: two, group: 'New here' })).status, 200);
  assert.deepEqual(await groupsNow(), ['New here', 'New here']);
  for (const [n, t] of two.entries()) assert.equal((await c('PUT', '/api/move', { ...t, group: was[n] })).status, 200);
  assert.deepEqual(await groupsNow(), was);
  for (const n of ['New here', 'First page']) assert.equal((await c('POST', '/api/groups/delete', { name: n, moveTo: 'Apps' })).status, 200);
  assert.equal((await c('POST', '/api/pages/delete', { name: 'Media' })).status, 200);
  assert.deepEqual((await c('GET', '/api/home')).json.pages, []);
});

test('icon upload accepts images only; export/import round trip', async () => {
  const c = client(base('open'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await c('POST', '/api/icons', png, { 'Content-Type': 'image/png' });
  assert.equal(up.status, 201);
  assert.equal((await c('GET', '/' + up.json.url)).status, 200);
  assert.equal((await c('POST', '/api/icons', Buffer.from('<script>'), { 'Content-Type': 'image/png' })).status, 400);
  const exp = await c('GET', '/api/export');
  assert.equal(exp.status, 200);
  assert.equal((await c('POST', '/api/import', '{"bad":', { 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await c('POST', '/api/import', exp.text, { 'Content-Type': 'application/json' })).status, 200);
});

test('Nginx Proxy Manager sync creates hosts once', async () => {
  const c = client(base('open'));
  const plan = (await c('POST', '/api/npm/plan', {})).json;
  assert.ok(plan.counts.new > 0);
  const done = (await c('POST', '/api/npm/sync', {})).json;
  assert.ok(done.results.every((r) => r.ok));
  const again = (await c('POST', '/api/npm/plan', {})).json;
  // Everything but this homepage itself, which Add all leaves out (see the dashboard test).
  assert.deepEqual(again.rows.filter((r) => r.status === 'new').map((r) => r.id), ['unraid-home']);
});

test('proxy hosts: hidden and unclaimed hosts are removable, remove all / add all, never auto-create and no proxy', async () => {
  const c = client(base('open'));
  const inNpm = async () => (await (await fetch('http://127.0.0.1:18605/__hosts')).json()).map((h) => h.domain_names[0]);
  const row = (p, id) => p.rows.find((r) => r.id === id);
  // Hidden from the homepage, but the host made in the previous test still exists: listed, and flagged.
  assert.equal((await c('PUT', '/api/apps/sonarr/hidden', { hidden: true })).status, 200);
  let p = (await c('POST', '/api/npm/plan', {})).json;
  assert.equal(row(p, 'sonarr').status, 'exists');
  assert.equal(row(p, 'sonarr').hidden, true);
  // A host under the main domain that no container uses is listed too.
  const orphan = p.rows.find((r) => r.status === 'orphan');
  assert.equal(orphan && orphan.domain, 'grafana.home.example.com');

  // Only what the list offers can be removed: not another app's host by number, not an unknown app.
  assert.equal((await c('POST', '/api/npm/remove', { hosts: [row(p, 'plex').hostId] })).status, 400);
  assert.equal((await c('POST', '/api/npm/remove', { ids: ['nope'] })).status, 400);
  assert.ok((await inNpm()).includes('plex.example.com'));

  // A host for an app's address that points somewhere else (and answers for a second name) can be removed too.
  const tok = (await (await fetch('http://127.0.0.1:18605/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'admin@example.com', secret: 'changeme' }) })).json()).token;
  const npmApi = (method, u, body) => fetch(`http://127.0.0.1:18605${u}`, { method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await npmApi('DELETE', `/api/nginx/proxy-hosts/${row(p, 'plex').hostId}`);
  await npmApi('POST', '/api/nginx/proxy-hosts', { domain_names: ['plex.example.com', 'media.example.com'], forward_scheme: 'http', forward_host: '10.9.9.9', forward_port: 1234 });
  p = (await c('POST', '/api/npm/plan', {})).json;
  assert.equal(row(p, 'plex').status, 'differs');
  assert.deepEqual(row(p, 'plex').alsoServes, ['media.example.com']);
  const rmElse = await c('POST', '/api/npm/remove', { ids: ['plex'] });
  assert.equal(rmElse.status, 200);
  assert.ok(rmElse.json.results.every((r) => r.ok));
  const left = await (await fetch('http://127.0.0.1:18605/__hosts')).json();
  assert.ok(!left.some((h) => h.domain_names.includes('plex.example.com') || h.domain_names.includes('media.example.com')));
  assert.equal(row(rmElse.json, 'plex').status, 'new');
  // Removing a host sets "never auto-create", not "no proxy": the timer won't bring it back, but Create can.
  assert.equal(row(rmElse.json, 'plex').off, false);
  assert.equal(row(rmElse.json, 'plex').noAuto, true);

  // Remove the hidden app's host the same way.
  const rm = await c('POST', '/api/npm/remove', { ids: ['sonarr'] });
  assert.equal(rm.status, 200);
  assert.ok(rm.json.results.every((r) => r.ok));
  assert.ok(!(await inNpm()).includes('sonarr.example.com'));
  assert.equal(row(rm.json, 'sonarr').status, 'new');
  assert.equal(row(rm.json, 'sonarr').noAuto, true);
  // And the unclaimed one.
  assert.equal((await c('POST', '/api/npm/remove', { hosts: [orphan.hostId] })).status, 200);
  assert.ok(!(await inNpm()).includes('grafana.home.example.com'));

  // Automatic creation for every app skips apps set to never auto-create...
  await c('PUT', '/api/apps/sonarr/hidden', { hidden: false });
  assert.equal((await c('PUT', '/api/options', { options: { NPM_AUTO_SYNC: true, NPM_AUTO_SCOPE: 'all' } })).status, 200);
  await sleep(2500);
  assert.ok(!(await inNpm()).includes('sonarr.example.com'));
  assert.ok(!(await inNpm()).includes('plex.example.com'));
  // ...until auto-create is allowed again for it.
  p = (await c('POST', '/api/npm/proxy', { id: 'sonarr', auto: true })).json;
  assert.equal(row(p, 'sonarr').noAuto, false);
  assert.equal(row(p, 'sonarr').auto, true);
  // "New containers only" still does not touch one that was already there...
  assert.equal((await c('PUT', '/api/options', { options: { NPM_AUTO_SCOPE: 'new' } })).status, 200);
  await sleep(2500);
  assert.ok(!(await inNpm()).includes('sonarr.example.com'));
  // ...and "every app" fills it in straight away, while plex (never auto-create) is still left alone.
  assert.equal((await c('PUT', '/api/options', { options: { NPM_AUTO_SCOPE: 'all' } })).status, 200);
  await sleep(2500);
  assert.ok((await inNpm()).includes('sonarr.example.com'));
  assert.ok(!(await inNpm()).includes('plex.example.com'));

  // "No proxy" blocks even Add all; never auto-create does not.
  assert.equal((await c('POST', '/api/npm/proxy', { id: 'plex', allow: false })).status, 200);
  assert.equal((await c('POST', '/api/npm/sync', {})).status, 200);
  assert.ok(!(await inNpm()).includes('plex.example.com'));
  assert.equal((await c('POST', '/api/npm/proxy', { id: 'plex', allow: true })).status, 200);
  p = (await c('POST', '/api/npm/sync', {})).json;
  assert.ok((await inNpm()).includes('plex.example.com'));
  assert.equal(row(p, 'plex').noAuto, true); // creating by hand leaves the auto choice as it was

  // Remove all: every host goes, the automatic-creation setting is left as it was, and each app is set to
  // never auto-create, so the timer does not quietly put them back.
  const before = (await c('POST', '/api/npm/plan', {})).json;
  const removable = before.rows.filter((r) => ['exists', 'differs', 'orphan'].includes(r.status)).length;
  assert.ok(removable >= 2);
  const wipe = await c('POST', '/api/npm/remove', { all: true });
  assert.equal(wipe.status, 200);
  assert.equal(wipe.json.results.length, removable);
  assert.ok(wipe.json.results.every((r) => r.ok));
  const opts = (await c('GET', '/api/options')).json.groups.flatMap((g) => g.options);
  assert.equal(opts.find((o) => o.key === 'NPM_AUTO_SYNC').value, true);
  const gone = async () => !(await (await fetch('http://127.0.0.1:18605/__hosts')).json()).some((h) => h.domain_names.some((d) => d.endsWith('example.com')));
  assert.ok(await gone());
  assert.equal(row(wipe.json, 'sonarr').noAuto, true);
  assert.equal(row(wipe.json, 'sonarr').off, false);
  assert.equal((await c('PUT', '/api/options', { options: { NPM_AUTO_SCOPE: 'new' } })).status, 200);
  assert.equal((await c('PUT', '/api/options', { options: { NPM_AUTO_SCOPE: 'all' } })).status, 200);
  await sleep(2500);
  assert.ok(await gone(), 'automatic creation must not bring removed hosts back');
  assert.equal((await c('POST', '/api/npm/remove', { all: true })).status, 400); // nothing left to remove

  // Add all missing puts every one back by hand.
  const addAll = await c('POST', '/api/npm/sync', {});
  assert.equal(addAll.status, 200);
  assert.ok(addAll.json.results.length > 0 && addAll.json.results.every((r) => r.ok));
  assert.equal(row(addAll.json, 'sonarr').status, 'exists');
  assert.equal(row(addAll.json, 'plex').status, 'exists');

  assert.equal((await c('PUT', '/api/options', { options: { NPM_AUTO_SYNC: null, NPM_AUTO_SCOPE: null } })).status, 200);
  assert.equal((await c('POST', '/api/npm/proxy', { id: 'nope', allow: false })).status, 404);
  assert.equal((await c('POST', '/api/npm/proxy', { id: 'plex' })).status, 400);
  assert.equal((await c('POST', '/api/npm/proxy', { id: 'plex', auto: 'no' })).status, 400);
});

test('proxy names: an app gets a friendlier address, and its proxy host can be renamed with it', async () => {
  const c = client(base('open'));
  const hosts = async () => (await (await fetch('http://127.0.0.1:18605/__hosts')).json());
  const names = async () => (await hosts()).flatMap((h) => h.domain_names);
  const row = (p, id) => p.rows.find((r) => r.id === id);
  let p = (await c('POST', '/api/npm/plan', {})).json;
  assert.equal(row(p, 'sonarr').status, 'exists');
  assert.equal(row(p, 'sonarr').defaultName, 'sonarr');
  assert.equal(row(p, 'sonarr').proxyName, '');
  const sonarrHost = row(p, 'sonarr').hostId;

  // Renamed together with its host: same host in NPM (same id, same target), new name only.
  let r = await c('POST', '/api/npm/rename', { id: 'sonarr', name: 'TV', host: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.from, 'sonarr.example.com');
  assert.equal(r.json.to, 'tv.example.com');
  assert.equal(r.json.renamedHost, true);
  const h = (await hosts()).find((x) => x.id === sonarrHost);
  assert.deepEqual(h.domain_names, ['tv.example.com']);
  assert.ok(!(await names()).includes('sonarr.example.com'));
  assert.equal(row(r.json, 'sonarr').status, 'exists');
  assert.equal(row(r.json, 'sonarr').domain, 'tv.example.com');
  assert.equal(row(r.json, 'sonarr').proxyName, 'tv');
  // The tile, the remote view and the bookmarks follow it.
  const home = (await c('GET', '/api/home')).json;
  assert.match(home.apps.find((a) => a.id === 'sonarr').remoteUrl, /^https:\/\/tv\.example\.com/);

  // Names that cannot be part of an address, or that another app (or another NPM host) already has.
  assert.equal((await c('POST', '/api/npm/rename', { id: 'plex', name: 'my tv' })).status, 400);
  assert.equal((await c('POST', '/api/npm/rename', { id: 'plex', name: 'a.b' })).status, 400);
  assert.equal((await c('POST', '/api/npm/rename', { id: 'plex', name: '-x' })).status, 400);
  assert.equal((await c('POST', '/api/npm/rename', { id: 'plex', name: 'tv' })).status, 409);
  const tok = (await (await fetch('http://127.0.0.1:18605/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'admin@example.com', secret: 'changeme' }) })).json()).token;
  const npmApi = (method, u, body) => fetch(`http://127.0.0.1:18605${u}`, { method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const foreign = await (await npmApi('POST', '/api/nginx/proxy-hosts', { domain_names: ['films.example.com'], forward_scheme: 'http', forward_host: '10.9.9.9', forward_port: 1 })).json();
  r = await c('POST', '/api/npm/rename', { id: 'plex', name: 'films', host: true });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /already has a proxy host for films\.example\.com/);
  assert.ok((await names()).includes('plex.example.com')); // nothing changed
  await npmApi('DELETE', `/api/nginx/proxy-hosts/${foreign.id}`);

  // Renamed without its host: the old host stays (listed as another address for plex), the new address is missing.
  r = await c('POST', '/api/npm/rename', { id: 'plex', name: 'movies', host: false });
  assert.equal(r.status, 200);
  assert.equal(r.json.renamedHost, false);
  assert.ok((await names()).includes('plex.example.com'));
  assert.equal(row(r.json, 'plex').status, 'new');
  assert.equal(row(r.json, 'plex').domain, 'movies.example.com');
  const old = r.json.rows.find((x) => x.status === 'linked' && x.domain === 'plex.example.com');
  assert.ok(old && old.linkedTo === 'plex', 'the old host is listed as another address for plex');
  // A name you chose is kept: the old host doesn't stand in for it.
  assert.ok(!row(r.json, 'plex').adopted);
  assert.equal((await c('POST', '/api/npm/remove', { hosts: [old.hostId] })).status, 200);

  // An address typed in by hand has no automatic name to change.
  assert.equal((await c('PUT', '/api/apps/radarr', { remoteUrl: 'https://films.example.org' })).status, 200);
  assert.equal((await c('POST', '/api/npm/rename', { id: 'radarr', name: 'films' })).status, 400);
  assert.equal((await c('PUT', '/api/apps/radarr', {})).status, 200);
  assert.equal((await c('POST', '/api/npm/rename', { id: 'nope', name: 'x' })).status, 404);

  // Back to the container's own names; the renamed host follows, and nothing is remembered.
  r = await c('POST', '/api/npm/rename', { id: 'sonarr', name: '', host: true });
  assert.equal(r.json.to, 'sonarr.example.com');
  assert.deepEqual((await hosts()).find((x) => x.id === sonarrHost).domain_names, ['sonarr.example.com']);
  r = await c('POST', '/api/npm/rename', { id: 'plex', name: 'plex' });
  assert.equal(row(r.json, 'plex').proxyName, '');
  assert.equal(row(r.json, 'plex').domain, 'plex.example.com');
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'open', 'settings.json'), 'utf8'));
  assert.equal(saved.apps.sonarr.proxyName, undefined);
  assert.equal(saved.apps.plex.proxyName, undefined);
  assert.equal((await c('POST', '/api/npm/sync', { ids: ['plex'] })).status, 200);
});

test('internet view: only apps with a proxy host, plus home-network links for someone signed in', async () => {
  // A stand-in for Cloudflare's "what is my address" page: the server's public address is 203.0.113.50.
  const ipSrv = require('node:http').createServer((q, r) => r.end('fl=1\nip=203.0.113.50\nts=1\n')).listen(18663);
  const B = 'http://127.0.0.1:18664';
  start('src/server.js', {
    DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18664', CONFIG_DIR: path.join(tmp, 'inet'), PASSWORD: PW,
    REMOTE_DOMAIN: 'net.example.org', HOST_IP: '192.168.5.105', PUBLIC_IP_URL: 'http://127.0.0.1:18663/',
    NPM_URL: 'http://127.0.0.1:18605', NPM_USER: 'admin@example.com', NPM_PASSWORD: 'changeme',
  });
  await waitFor(`${B}/api/health`);
  const lan = client(B);
  // Only plex gets a proxy host under this domain; sonarr gets an address typed in by hand.
  assert.equal((await lan('POST', '/api/npm/sync', { ids: ['plex'] })).status, 200);
  assert.equal((await lan('PUT', '/api/apps/sonarr', { remoteUrl: 'https://tv.elsewhere.example/' })).status, 200);

  // The home-network view says which internet addresses really work (the bookmarks file uses this).
  const lanView = (await lan('GET', '/api/home')).json;
  assert.equal(lanView.apps.find((a) => a.id === 'plex').internet, true);
  assert.equal(lanView.apps.find((a) => a.id === 'sonarr').internet, true);
  assert.equal(lanView.apps.find((a) => a.id === 'pihole').internet, false);

  const away = { 'X-Forwarded-For': '198.51.100.7' };
  const home = { 'X-Forwarded-For': '203.0.113.50' };
  const r = client(B);
  assert.equal((await r('GET', '/api/home', undefined, away)).status, 401); // the internet still needs the login
  assert.equal((await r('POST', '/api/login', { password: PW }, away)).status, 200);
  await sleep(6000); // the public-address lookup runs a few seconds after start
  const view = (await r('GET', '/api/home', undefined, away)).json;
  const app = (id) => view.apps.find((a) => a.id === id);
  assert.equal(view.remote, true);
  assert.equal(app('plex').internet, true);
  assert.equal(app('plex').url, 'https://plex.net.example.org');
  assert.equal(app('sonarr').internet, true); // typed by hand: always shown
  assert.equal(app('pihole').internet, false); // automatic address, no proxy host: not an internet tile
  assert.equal(app('pihole').url, '');
  assert.equal(app('pihole').lanUrl, 'http://192.168.1.53/admin'); // but a home-network link, signed in
  assert.match(app('plex').lanUrl, /^http:\/\/192\.168\.5\.105:32400/); // [HOST] becomes HOST_IP
  assert.equal(view.remoteLinks.lan, true);
  assert.equal(view.remoteLinks.home, false); // 198.51.100.7 is not the server's public address
  assert.equal(view.readOnly, true); // the internet view still cannot change anything
  // Same login from the server's own public address: probably at home.
  const fromHome = (await r('GET', '/api/home', undefined, home)).json;
  assert.equal(fromHome.remoteLinks.home, true);
  assert.equal(fromHome.readOnly, true); // a guess, never trust

  // REMOTE_ONLY_PROXIED off: every app with an address is an internet tile again.
  assert.equal((await lan('PUT', '/api/options', { options: { REMOTE_ONLY_PROXIED: false } })).status, 200);
  assert.equal((await r('GET', '/api/home', undefined, away)).json.apps.find((a) => a.id === 'pihole').internet, true);
  // REMOTE_LAN_LINKS off: no home-network addresses at all.
  assert.equal((await lan('PUT', '/api/options', { options: { REMOTE_LAN_LINKS: false } })).status, 200);
  const noLan = (await r('GET', '/api/home', undefined, away)).json;
  assert.ok(noLan.apps.every((a) => !('lanUrl' in a)));
  assert.equal(noLan.remoteLinks.lan, false);

  // With the login off, nobody on the internet ever gets a home-network address.
  const open = (await client(base('open'))('GET', '/api/home', undefined, away)).json;
  assert.equal(open.remote, true);
  assert.ok(open.apps.every((a) => !('lanUrl' in a)) && open.links.every((l) => !('lanUrl' in l)));
  assert.equal(open.remoteLinks.lan, false);

  // NPM set up the usual Unraid way, forwarding to the container's name and internal port, counts as that
  // app's own host: in place on the Proxies page, and a working internet address.
  assert.equal((await lan('PUT', '/api/options', { options: { REMOTE_ONLY_PROXIED: null, REMOTE_LAN_LINKS: null } })).status, 200);
  const tok = (await (await fetch('http://127.0.0.1:18605/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'admin@example.com', secret: 'changeme' }) })).json()).token;
  await fetch('http://127.0.0.1:18605/api/nginx/proxy-hosts', { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ domain_names: ['pihole.net.example.org'], forward_scheme: 'http', forward_host: 'pihole', forward_port: 80 }) });
  const plan = (await lan('POST', '/api/npm/plan', {})).json;
  assert.equal(plan.rows.find((x) => x.id === 'pihole').status, 'exists');
  assert.equal((await lan('GET', '/api/home')).json.apps.find((a) => a.id === 'pihole').internet, true);
  assert.equal((await r('GET', '/api/home', undefined, away)).json.apps.find((a) => a.id === 'pihole').internet, true);
  ipSrv.close();
});

test('Cloudflare helper previews, adds, then reports in place', async () => {
  const c = client(base('open'));
  const plan = (await c('POST', '/api/cloudflare/plan', {})).json;
  assert.deepEqual(plan.rows.map((r) => r.status), ['new', 'new']);
  const done = (await c('POST', '/api/cloudflare/apply', {})).json;
  assert.ok(done.results.every((r) => r.ok));
  assert.deepEqual(done.rows.map((r) => r.status), ['exists', 'exists']);
});

test('login is required, wrong password rejected, lockout, correct password works', async () => {
  const anon = client(base('auth'));
  assert.equal((await anon('GET', '/api/home')).status, 401);
  const bad = await anon('POST', '/api/login', { password: 'nope-nope-nope' });
  assert.equal(bad.status, 401);
  const ok = await anon('POST', '/api/login', { password: PW });
  assert.equal(ok.status, 200);
  assert.equal((await anon('GET', '/api/home')).status, 200);
  for (let i = 0; i < 6; i++) await client(base('auth'))('POST', '/api/login', { password: 'bad-bad-bad-bad' });
  const locked = await client(base('auth'))('POST', '/api/login', { password: 'bad-bad-bad-bad' });
  assert.ok([401, 429].includes(locked.status));
  assert.match(JSON.stringify(locked.json), /ocked|too many|try again/i);
});

test('authenticator: set up with the password, then password OR a code signs in', async () => {
  const c = client(base('tfa'));
  // the login page says to fill in one field or the other
  assert.match((await client(base('tfa'))('GET', '/login')).text, /id="login-hint"[\s\S]*?not both/);
  assert.equal((await c('POST', '/api/login', { password: PW })).status, 200);
  const setup = (await c('POST', '/api/2fa/setup', {})).json;
  const secret = totp.b32decode(setup.secret);
  const step = Math.floor(Date.now() / 30000);
  const code = totp.hotp(secret, step);
  const en = await c('POST', '/api/2fa/enable', { code, password: PW });
  assert.equal(en.status, 200);
  assert.equal(en.json.recovery.length, 8);
  // password alone still works
  assert.equal((await client(base('tfa'))('POST', '/api/login', { password: PW })).status, 200);
  // the code used for setup can't be replayed, a later one signs in with no password
  assert.equal((await client(base('tfa'))('POST', '/api/login', { code })).status, 401);
  assert.equal((await client(base('tfa'))('POST', '/api/login', { code: totp.hotp(secret, step + 1) })).status, 200);
  // a recovery code alone works once
  assert.equal((await client(base('tfa'))('POST', '/api/login', { code: en.json.recovery[0] })).status, 200);
  assert.equal((await client(base('tfa'))('POST', '/api/login', { code: en.json.recovery[0] })).status, 401);
  // nothing at all is refused
  assert.equal((await client(base('tfa'))('POST', '/api/login', {})).status, 400);
});

test('TRUST_PROXY=off still treats proxied traffic as remote (fails closed)', async () => {
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18632', CONFIG_DIR: path.join(tmp, 'noproxy'), TRUST_PROXY: 'false' });
  await waitFor('http://127.0.0.1:18632/api/health');
  const c = client('http://127.0.0.1:18632');
  // straight from the LAN: editable
  assert.equal((await c('GET', '/api/home')).json.remote, false);
  assert.equal((await c('PUT', '/api/settings', { title: 'LAN edit' })).status, 200);
  // the same address, but the request carries proxy headers: remote, so read-only and a slim payload
  const viaProxy = { 'X-Forwarded-For': '203.0.113.9' };
  const home = (await c('GET', '/api/home', undefined, viaProxy)).json;
  assert.equal(home.remote, true);
  assert.equal(home.stats, null);
  assert.equal(home.hostIp, '');
  assert.equal((await c('PUT', '/api/settings', { title: 'remote edit' }, viaProxy)).status, 403);
});

test('a flood of IPv6 addresses in one /64 cannot dodge the lockout', async () => {
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PASSWORD: PW, REQUIRE_LOGIN_LAN: 'true', PORT: '18633', CONFIG_DIR: path.join(tmp, 'v6'), LOGIN_MAX_ATTEMPTS: '3' });
  await waitFor('http://127.0.0.1:18633/api/health');
  const c = client('http://127.0.0.1:18633');
  const addr = (n) => ({ 'X-Forwarded-For': `2001:db8:abcd:1234::${n.toString(16)}` });
  for (let i = 1; i <= 4; i++) await c('POST', '/api/login', { password: 'wrong-wrong-wrong' }, addr(i));
  // a fresh address in the same /64 is already locked out
  const locked = await c('POST', '/api/login', { code: '123456' }, addr(99));
  assert.equal(locked.status, 429);
  // a different /64 is unaffected
  const other = await c('POST', '/api/login', { password: 'wrong-wrong-wrong' }, { 'X-Forwarded-For': '2001:db8:abcd:9999::5' });
  assert.equal(other.status, 401);
});

test('the lock is lifted by signing in, so it can always be undone', async () => {
  const dir = path.join(tmp, 'locked');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18645', CONFIG_DIR: dir, PASSWORD: PW });
  await waitFor('http://127.0.0.1:18645/api/health');

  // not signed in (the LAN needs no login by default), so turn the lock on from the page
  const open1 = client('http://127.0.0.1:18645');
  assert.equal((await open1('GET', '/api/home')).json.readOnly, false);
  assert.equal((await open1('PUT', '/api/options', { options: { READ_ONLY: true } })).status, 200);

  // now an unsigned visitor can look but not change, and the page tells them why
  const anon = client('http://127.0.0.1:18645');
  const home = (await anon('GET', '/api/home')).json;
  assert.equal(home.readOnly, true);
  assert.equal(home.locked, true, 'the page should say it is locked, not just read-only');
  const refused = await anon('PUT', '/api/settings', { title: 'nope' });
  assert.equal(refused.status, 403);
  assert.match(refused.json.error, /[Ss]ign in/);
  assert.equal((await anon('GET', '/api/options')).status, 403);

  // signing in lifts it — including for the setting itself, which is the whole point
  assert.equal((await anon('POST', '/api/login', { password: PW })).status, 200);
  const inHome = (await anon('GET', '/api/home')).json;
  assert.equal(inHome.readOnly, false);
  assert.equal(inHome.locked, false);
  assert.equal((await anon('GET', '/api/options')).status, 200);
  assert.equal((await anon('PUT', '/api/options', { options: { READ_ONLY: false } })).status, 200);
  assert.equal((await client('http://127.0.0.1:18645')('GET', '/api/home')).json.readOnly, false);
});

test('the lock cannot be set when there is no login to undo it with', async () => {
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18646', CONFIG_DIR: path.join(tmp, 'nolock') });
  await waitFor('http://127.0.0.1:18646/api/health');
  const c = client('http://127.0.0.1:18646');
  const r = await c('PUT', '/api/options', { options: { READ_ONLY: true } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /login/i);
  assert.equal((await c('GET', '/api/home')).json.readOnly, false);
});

test('alerts: email is first, each channel can be tested on its own, settings apply live', async () => {
  const dir = path.join(tmp, 'alerts');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18643', CONFIG_DIR: dir });
  await waitFor('http://127.0.0.1:18643/api/health');
  const c = client('http://127.0.0.1:18643');

  const group = (await c('GET', '/api/options')).json.groups.find((g) => g.id === 'alerts');
  assert.match(group.options[0].label, /^Email/, 'email should come first');
  assert.equal(group.options.filter((o) => o.test).length, 5, 'every channel needs a test button');
  assert.equal(group.options.find((o) => o.key === 'NOTIFY_EMAIL_TO').test, 'email');

  // nothing set up yet
  assert.equal((await c('POST', '/api/notify/test', {})).status, 400);
  const notReady = await c('POST', '/api/notify/test', { channel: 'ntfy' });
  assert.equal(notReady.status, 200);
  assert.match(notReady.json.results.ntfy, /not set up/);

  // setting a channel on the page works without a restart
  const hookPort = 18652;
  const hook = `http://127.0.0.1:${hookPort}/hook`;
  const hits = [];
  const srv = require('node:http').createServer((req, res) => { hits.push(req.url); res.writeHead(200); res.end('ok'); });
  await new Promise((r) => srv.listen(hookPort, '127.0.0.1', r));
  try {
    assert.equal((await c('PUT', '/api/options', { options: { NOTIFY_WEBHOOK_URL: hook } })).status, 200);
    assert.deepEqual((await c('GET', '/api/home')).json.notify.channels, ['webhook']);
    await sleep(300); // saving settings is itself an alertable event, so let that one land first
    const before = hits.length;
    const sent = await c('POST', '/api/notify/test', { channel: 'webhook' });
    assert.equal(sent.json.results.webhook, 'sent', JSON.stringify(sent.json));
    assert.equal(Object.keys(sent.json.results).length, 1, 'only the channel asked for should be used');
    assert.equal(hits.length - before, 1, 'the test should send exactly one message');
  } finally { srv.close(); }
});

test('settings: seeded from the template, changed on the page, reset back again', async () => {
  const dir = path.join(tmp, 'opts');
  start('src/server.js', {
    DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18642', CONFIG_DIR: dir,
    TITLE: 'From The Template', GEO_BLOCK: 'CN,RU', NOTIFY_SMTP_PASSWORD: 'app-password-here',
  });
  await waitFor('http://127.0.0.1:18642/api/health');
  const c = client('http://127.0.0.1:18642');

  // first start copied what the template set into options.json (written in the background, so wait for it)
  for (let i = 0; i < 40 && !fs.existsSync(path.join(dir, 'options.json')); i++) await sleep(50);
  const seeded = JSON.parse(fs.readFileSync(path.join(dir, 'options.json'), 'utf8')).options;
  assert.equal(seeded.TITLE, 'From The Template');
  assert.equal(seeded.GEO_BLOCK, 'CN,RU');
  assert.equal((fs.statSync(path.join(dir, 'options.json')).mode & 0o777).toString(8), '600');

  const all = (await c('GET', '/api/options')).json;
  const find = (k) => all.groups.flatMap((g) => g.options).find((o) => o.key === k);
  assert.ok(all.groups.length >= 8, 'settings should be grouped');
  assert.ok(all.groups.every((g) => g.title && g.options.length), 'every group needs a title and options');
  assert.ok(all.groups.flatMap((g) => g.options).every((o) => o.label && o.type), 'every option needs a label and a type');
  assert.equal(find('TITLE').value, 'From The Template');
  assert.equal(find('SHOW_STOPPED').source, 'default');
  assert.equal(find('PASSWORD'), undefined, 'the login password is not a settings-page option');

  // secrets are never sent to the browser, only whether one is set
  const pwOpt = find('NOTIFY_SMTP_PASSWORD');
  assert.equal(pwOpt.secret, true);
  assert.equal(pwOpt.value, null);
  assert.equal(pwOpt.isSet, true);
  assert.ok(!JSON.stringify(all).includes('app-password-here'), 'a stored secret must not reach the page');

  // a change on the page takes effect without a restart
  const put = await c('PUT', '/api/options', { options: { TITLE: 'From The Page', SHOW_STOPPED: false, ANALYTICS: false } });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.needsRestart, ['ANALYTICS']);
  assert.equal((await c('GET', '/api/home')).json.title, 'From The Page');

  // reset hands the setting back to the container variable
  assert.equal((await c('PUT', '/api/options', { options: { TITLE: null } })).status, 200);
  assert.equal((await c('GET', '/api/home')).json.title, 'From The Template');

  // bad values are refused rather than stored
  assert.equal((await c('PUT', '/api/options', { options: { NOT_A_SETTING: 1 } })).status, 400);
  assert.equal((await c('PUT', '/api/options', { options: { ANALYTICS_IP_MODE: 'sideways' } })).status, 400);

  // numbers are clamped to the range the schema gives them
  await c('PUT', '/api/options', { options: { RATE_LIMIT_PER_MIN: 999999999 } });
  assert.equal((await c('GET', '/api/options')).json.groups.flatMap((g) => g.options).find((o) => o.key === 'RATE_LIMIT_PER_MIN').value, 100000);

  // and settings are not readable over the internet
  assert.equal((await c('GET', '/api/options', undefined, { 'X-Forwarded-For': '203.0.113.6' })).status, 403);
});

test('home network needs no login by default; the internet always does', async () => {
  const dir = path.join(tmp, 'lanopen');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18640', CONFIG_DIR: dir, PASSWORD: PW });
  await waitFor('http://127.0.0.1:18640/api/health');
  const c = client('http://127.0.0.1:18640');
  // straight from the LAN: in, with no cookie at all
  const home = await c('GET', '/api/home');
  assert.equal(home.status, 200);
  assert.equal(home.json.auth.signedIn, false);
  assert.equal(home.json.auth.loginOn, true);
  assert.equal(home.json.auth.session.requireLoginLan, false);
  assert.equal(home.json.auth.session.lanMinutes, 0);
  assert.equal(home.json.auth.session.remoteMinutes, 30);
  // through a proxy: still needs the login
  assert.equal((await c('GET', '/api/home', undefined, { 'X-Forwarded-For': '203.0.113.4' })).status, 401);

  // turning it on from the Settings page takes effect at once, and then the LAN needs a login too
  assert.equal((await c('PUT', '/api/options', { options: { REQUIRE_LOGIN_LAN: true, SESSION_TIMEOUT_LAN: 120 } })).status, 200);
  const anon = client('http://127.0.0.1:18640');
  assert.equal((await anon('GET', '/api/home')).status, 401);
  assert.equal((await anon('POST', '/api/login', { password: PW })).status, 200);
  const inHome = (await anon('GET', '/api/home')).json;
  assert.equal(inHome.auth.signedIn, true);
  assert.equal(inHome.auth.session.lanMinutes, 120);

  // and back off again
  assert.equal((await anon('PUT', '/api/options', { options: { REQUIRE_LOGIN_LAN: null, SESSION_TIMEOUT_LAN: null } })).status, 200);
  assert.equal((await client('http://127.0.0.1:18640')('GET', '/api/home')).status, 200);
  await sleep(300); // the save is written in the background
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'options.json'), 'utf8')).options;
  assert.ok(!('REQUIRE_LOGIN_LAN' in saved), 'a reset setting should fall back to the container variable');
});

test('a session times out on the internet but not on the home network', async () => {
  // 1 minute from the internet, never on the LAN; the cookie is issued once and judged per request
  start('src/server.js', {
    DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18641', CONFIG_DIR: path.join(tmp, 'sess'),
    PASSWORD: PW, REQUIRE_LOGIN_LAN: 'true', SESSION_TIMEOUT_LAN: '0', SESSION_TIMEOUT_REMOTE: '1',
  });
  await waitFor('http://127.0.0.1:18641/api/health');
  const c = client('http://127.0.0.1:18641');
  assert.equal((await c('POST', '/api/login', { password: PW })).status, 200);
  const cookie = c.cookie();
  assert.match(cookie, /^uh_session=/);

  const call = (headers) => fetch('http://127.0.0.1:18641/api/home', { headers: { Cookie: cookie, ...headers } });
  assert.equal((await call()).status, 200);                                            // LAN: fine
  assert.equal((await call({ 'X-Forwarded-For': '203.0.113.8' })).status, 200);        // internet: fresh, fine

  // the same session, but last used two minutes ago
  const old = ageCookie(cookie, path.join(tmp, 'sess'), 2 * 60e3);
  const aged = (headers) => fetch('http://127.0.0.1:18641/api/home', { headers: { Cookie: old, ...headers } });
  assert.equal((await aged({ 'X-Forwarded-For': '203.0.113.8' })).status, 401, 'an idle internet session should expire');
  assert.equal((await aged()).status, 200, 'the same session should still work on the home network');
});

test('connection status reports Nginx Proxy Manager and Cloudflare', async () => {
  const c = client(base('open')); // this server points at both mocks
  const r = await c('GET', '/api/connections');
  assert.equal(r.status, 200);
  assert.equal(r.json.npm.configured, true);
  assert.equal(r.json.npm.ok, true, JSON.stringify(r.json.npm));
  assert.match(r.json.npm.detail, /proxy host/);
  assert.equal(r.json.cloudflare.ok, true, JSON.stringify(r.json.cloudflare));
  assert.equal(r.json.cloudflare.status, 'healthy');
  assert.match(r.json.cloudflare.detail, /home/);

  // a server with no NPM or Cloudflare says so rather than failing
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18638', CONFIG_DIR: path.join(tmp, 'connbare') });
  await waitFor('http://127.0.0.1:18638/api/health');
  const r2 = await client('http://127.0.0.1:18638')('GET', '/api/connections');
  assert.equal(r2.json.npm.configured, false);
  assert.equal(r2.json.cloudflare.configured, false);

  // wrong credentials come back as "not connected", not as a broken page
  start('src/server.js', {
    DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18637', CONFIG_DIR: path.join(tmp, 'conn'),
    NPM_URL: 'http://127.0.0.1:18605', NPM_USER: 'admin@example.com', NPM_PASSWORD: 'nope',
    CLOUDFLARE_API_BASE: 'http://127.0.0.1:18606/client/v4', CLOUDFLARE_API_TOKEN: 'badtoken', CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_TUNNEL_ID: 't1',
  });
  await waitFor('http://127.0.0.1:18637/api/health');
  const bad = (await client('http://127.0.0.1:18637')('GET', '/api/connections')).json;
  assert.equal(bad.npm.ok, false);
  assert.ok(bad.npm.error, 'expected an NPM error message');
  assert.equal(bad.cloudflare.ok, false);
  assert.ok(bad.cloudflare.error);
});

test('visitor history: records page loads and blocks, rolls up by day, LAN only', async () => {
  const dir = path.join(tmp, 'viz');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18634', CONFIG_DIR: dir, PASSWORD: PW, GEO_BLOCK: 'CN' });
  await waitFor('http://127.0.0.1:18634/api/health');
  const c = client('http://127.0.0.1:18634');
  await c('GET', '/login');                                        // a page load while signed out
  await c('POST', '/api/login', { password: 'wrong-wrong-wrong' }); // a failed sign-in
  assert.equal((await c('POST', '/api/login', { password: PW })).status, 200);
  await c('GET', '/');                                             // a page load while signed in
  // a visitor from a blocked country, through a proxy
  const cn = { 'X-Forwarded-For': '203.0.113.9', 'CF-IPCountry': 'CN' };
  assert.equal((await c('GET', '/', undefined, cn)).status, 403);

  await sleep(2600); // let the buffered writes land
  const a = (await c('GET', '/api/analytics?days=7')).json;
  assert.equal(a.enabled, true);
  const today = a.series[a.series.length - 1];
  assert.ok(today.visits >= 2, `expected page loads, got ${today.visits}`);
  assert.equal(today.loginFail, 1);
  assert.equal(today.loginOk, 1);
  assert.ok(today.blocked >= 1);
  assert.ok(a.totals.visits >= 2 && a.countries.length);
  assert.ok(a.recent.some((e) => e.kind === 'blocked_geo' && e.country === 'CN'));
  assert.ok(a.recent.some((e) => e.kind === 'login_fail'));

  // it is a flat file in /config, nothing else
  const files = fs.readdirSync(path.join(dir, 'analytics'));
  assert.ok(files.includes('daily.json'), files.join(','));
  assert.ok(files.some((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)), files.join(','));
  const rolled = JSON.parse(fs.readFileSync(path.join(dir, 'analytics', 'daily.json'), 'utf8'));
  assert.equal(rolled.version, 1);
  assert.ok(Object.keys(rolled.days).length >= 1);

  // CSV download
  const csv = await c('GET', '/api/analytics/export?days=7');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /^day,visits,uniq,lan,remote,opened,loginOk,loginFail,lockout,blocked,probes\n/);

  // never over the internet, even when signed in
  const remote = await c('GET', '/api/analytics', undefined, { 'X-Forwarded-For': '203.0.113.5' });
  assert.equal(remote.status, 403);
});

test('history records scans, app opens, sign-in method and availability', async () => {
  const dir = path.join(tmp, 'viz2');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18639', CONFIG_DIR: dir, PASSWORD: PW });
  await waitFor('http://127.0.0.1:18639/api/health');
  const c = client('http://127.0.0.1:18639');
  assert.equal((await c('POST', '/api/login', { password: PW })).status, 200);

  // scanner probes are recorded; the paths browsers ask for by habit are not
  for (const p of ['/wp-login.php', '/.env', '/wp-login.php']) assert.equal((await c('GET', p)).status, 404);
  for (const p of ['/favicon.ico', '/robots.txt', '/icons/deadbeefdeadbeef.png']) await c('GET', p);

  // opening a tile
  assert.equal((await c('POST', '/api/click', { id: 'plex' })).status, 204);
  assert.equal((await c('POST', '/api/click', { id: 'plex' })).status, 204);
  assert.equal((await c('POST', '/api/click', { id: 'sonarr' })).status, 204);
  assert.equal((await c('POST', '/api/click', { id: '' })).status, 204); // no id: accepted, counted as nothing

  await sleep(2600);
  const a = (await c('GET', '/api/analytics?days=2')).json;
  assert.equal(a.totals.probes, 3, JSON.stringify(a.paths));
  const probed = Object.fromEntries(a.paths.map((x) => [x.name, x.count]));
  assert.equal(probed['/wp-login.php'], 2);
  assert.equal(probed['/.env'], 1);
  assert.ok(!probed['/favicon.ico'] && !probed['/robots.txt'], 'routine 404s should be ignored');
  assert.ok(!a.paths.some((x) => x.name.startsWith('/icons/')));

  assert.equal(a.totals.opened, 3);
  assert.deepEqual(a.opens, [{ name: 'plex', count: 2 }, { name: 'sonarr', count: 1 }]);
  assert.equal(a.methods.password, 1, JSON.stringify(a.methods));
  assert.match((await c('GET', '/api/analytics/export?days=2')).text, /^day,visits,uniq,lan,remote,opened,/);
});

test('availability is counted per app from the uptime checks', async () => {
  const A = require('../src/analytics');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-av-'));
  const a = A({ configDir: dir });
  a.start();
  for (let i = 0; i < 200; i++) a.check('plex', 'Plex', i >= 6);   // 6 missed checks
  for (let i = 0; i < 200; i++) a.check('sonarr', 'Sonarr', true);
  a.record({ kind: 'uptime_down', detail: 'plex', appName: 'Plex' });
  a.record({ kind: 'uptime_up', detail: 'plex', appName: 'Plex' });
  await a.flush();
  const plex = a.summary(2).apps.find((x) => x.id === 'plex');
  assert.equal(plex.name, 'Plex');
  assert.equal(plex.checks, 200);
  assert.equal(plex.down, 6);
  assert.equal(plex.up, 97);
  assert.equal(plex.outages, 1);
  assert.equal(a.summary(2).apps.find((x) => x.id === 'sonarr').up, 100);

  // the counters survive a restart, because they never go through the raw log
  const b = A({ configDir: dir });
  b.start();
  assert.equal(b.summary(2).apps.find((x) => x.id === 'plex').checks, 200);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('visitor history can be turned off, and addresses can be masked', async () => {
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18635', CONFIG_DIR: path.join(tmp, 'vizoff'), ANALYTICS: 'false' });
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18636', CONFIG_DIR: path.join(tmp, 'vizmask'), ANALYTICS_IP_MODE: 'masked' });
  await waitFor('http://127.0.0.1:18635/api/health');
  await waitFor('http://127.0.0.1:18636/api/health');
  assert.equal((await client('http://127.0.0.1:18635')('GET', '/api/analytics')).json.enabled, false);
  assert.equal(fs.existsSync(path.join(tmp, 'vizoff', 'analytics')), false);

  const m = client('http://127.0.0.1:18636');
  await m('GET', '/', undefined, { 'X-Forwarded-For': '203.0.113.77' });
  await sleep(2600);
  const a = (await m('GET', '/api/analytics?days=1')).json;
  assert.ok(a.ips.some((x) => x.name === '203.0.113.0'), JSON.stringify(a.ips));
  assert.ok(!a.ips.some((x) => x.name === '203.0.113.77'));
});

test('template-only settings come from the container and cannot be changed on the page', async () => {
  const dir = path.join(tmp, 'tmpl');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18662', CONFIG_DIR: dir, TRUST_PROXY: 'false', TITLE: 'From Template' });
  await waitFor('http://127.0.0.1:18662/api/health');
  const c = client('http://127.0.0.1:18662');
  const all = (await c('GET', '/api/options')).json;
  const find = (key) => all.groups.flatMap((g) => g.options).find((o) => o.key === key);
  const trust = find('TRUST_PROXY');
  assert.equal(trust.locked, true);
  assert.equal(trust.source, 'container');
  assert.equal(trust.value, false);
  assert.equal(find('TITLE').locked, false);
  // Refused on the page, and nothing is written for it.
  const refused = await c('PUT', '/api/options', { options: { TRUST_PROXY: true } });
  assert.equal(refused.status, 400);
  assert.match(refused.text, /Unraid template/);
  // Ordinary settings still change.
  assert.equal((await c('PUT', '/api/options', { options: { TITLE: 'Page Wins' } })).status, 200);
  await sleep(300);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'options.json'), 'utf8')).options;
  assert.equal(saved.TRUST_PROXY, undefined);
  assert.equal(saved.TITLE, 'Page Wins');
  assert.equal((await c('GET', '/api/options')).json.groups.flatMap((g) => g.options).find((o) => o.key === 'TITLE').value, 'Page Wins');
});

test('settings file in /config fills in options (and wins over container variables)', async () => {
  const dir = path.join(tmp, 'filecfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server-home.env'), '# comment\nTITLE="From The File"\nexport SHOW_STATS=false\nPORT=1\nBOGUS=1\nREMOTE_DOMAIN=file.example # trailing\n');
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18630', CONFIG_DIR: dir, TITLE: 'From Env' });
  await waitFor('http://127.0.0.1:18630/api/health');
  const home = (await client('http://127.0.0.1:18630')('GET', '/api/home')).json;
  assert.equal(home.title, 'From The File');
  assert.equal(home.remoteDomainDefault, 'file.example');
  assert.ok(!fs.existsSync(path.join(dir, 'server-home.env.example')), 'no files are created');
});

test('container controls: off by default, work when enabled, never on unknown names', async () => {
  const off = client(base('open'));
  assert.equal((await off('POST', '/api/containers/sonarr/restart', {})).status, 403);
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18631', CONFIG_DIR: path.join(tmp, 'ctl'), DOCKER_CONTROLS: 'true' });
  await waitFor('http://127.0.0.1:18631/api/health');
  const c = client('http://127.0.0.1:18631');
  assert.equal((await c('GET', '/api/home')).json.dockerControls, true);
  assert.equal((await c('POST', '/api/containers/sonarr/restart', {})).status, 200);
  assert.equal((await c('POST', '/api/containers/sonarr/stop', {})).status, 200);
  assert.equal((await c('POST', '/api/containers/sonarr/stop', {})).json.unchanged, true);
  assert.equal((await c('POST', '/api/containers/sonarr/start', {})).status, 200);
  assert.equal((await c('POST', '/api/containers/does-not-exist/start', {})).status, 404);
  assert.equal((await c('POST', '/api/containers/..%2Fsonarr/start', {})).status, 404);
  assert.ok((await c('GET', '/api/activity')).json.events.some((e) => e.type === 'container_action'));
});

test('totp matches the RFC 6238 test vector', () => {
  assert.equal(totp.hotp(Buffer.from('12345678901234567890'), 1, 8), '94287082');
});

test('email alerts speak SMTP (login, recipients, body)', async () => {
  const net = require('node:net');
  const sendMail = require('../src/smtp');
  const seen = [];
  const srv = net.createServer((s) => {
    let data = false, buf = '';
    s.write('220 hi\r\n');
    s.on('data', (d) => {
      buf += d;
      let i;
      while (data ? (i = buf.indexOf('\r\n.\r\n')) >= 0 : (i = buf.indexOf('\r\n')) >= 0) {
        if (data) { seen.push(buf.slice(0, i)); buf = buf.slice(i + 5); data = false; s.write('250 ok\r\n'); continue; }
        const l = buf.slice(0, i); buf = buf.slice(i + 2); seen.push(l);
        if (/^EHLO/.test(l)) s.write('250-x\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/.test(l)) s.write('235 ok\r\n');
        else if (/^DATA/.test(l)) { data = true; s.write('354 go\r\n'); }
        else if (/^QUIT/.test(l)) s.end('221 bye\r\n');
        else s.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => srv.listen(18620, '127.0.0.1', r));
  const r = await sendMail({ host: '127.0.0.1', port: 18620, mode: 'none', user: 'u', pass: 'p' },
    { from: 'a@x.com', to: ['b@x.com', 'c@x.com'], subject: 'Hello', text: 'Body line' });
  srv.close();
  assert.equal(r.ok, true);
  assert.ok(seen.some((l) => l === 'RCPT TO:<c@x.com>'));
  const mail = seen.find((l) => l.includes('Subject: Hello'));
  assert.ok(Buffer.from(mail.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString().includes('Body line'));
});

test('bookmark sync list: home network only, addresses filled in, same login rules as the page', async () => {
  const c = client(base('open'));
  const r = await c('GET', '/api/bookmarks');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.items) && r.json.items.length > 0);
  assert.ok(Array.isArray(r.json.groups));
  const sonarr = r.json.items.find((i) => i.id === 'sonarr');
  // The server's address is filled in, like the page does for tiles: HOST_IP if set (an earlier test sets
  // one on this server), otherwise the address the list was asked on.
  const hostIp = (await c('GET', '/api/home')).json.hostIp;
  assert.match(sonarr.home, new RegExp(`^http://${(hostIp || '127.0.0.1').replace(/\./g, '\\.')}:\\d+/`));
  assert.ok(!r.text.includes('[HOST]'));
  for (const i of r.json.items) {
    assert.ok(i.home || i.internet);
    for (const u of [i.home, i.internet]) if (u) assert.match(u, /^https?:\/\//);
    assert.equal(typeof i.hidden, 'boolean');
  }
  // A bad Host header can't end up in the addresses.
  const bad = await c('GET', '/api/bookmarks', undefined, { Host: 'evil"><x' });
  if (bad.status === 200) assert.ok(!bad.text.includes('evil'));
  // Over the internet (through a proxy or tunnel): refused.
  const away = await c('GET', '/api/bookmarks', undefined, { 'X-Forwarded-For': '203.0.113.9' });
  assert.equal(away.status, 403);
  // Home-network login on: needs the sign-in, like the page.
  const a = client(base('auth'));
  assert.equal((await a('GET', '/api/bookmarks')).status, 401);
  assert.equal((await a('POST', '/api/login', { password: PW })).status, 200);
  const ok = await a('GET', '/api/bookmarks');
  assert.equal(ok.status, 200);
  assert.ok(ok.json.items.length > 0);
});

test('version and the bookmarks extension download on the home network', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const c = client(base('open'));
  const home = (await c('GET', '/api/home')).json;
  assert.equal(home.version, pkg.version);
  assert.equal(home.extension, true);
  // Not shown over the internet.
  const away = (await c('GET', '/api/home', undefined, { 'X-Forwarded-For': '203.0.113.9' })).json;
  assert.ok(!away.version);
  assert.ok(!away.extension);

  const zlib = require('node:zlib');
  const unzip = (zip) => {
    assert.equal(zip.readUInt32LE(0), 0x04034b50); // "PK\3\4"
    const files = {};
    let at = 0;
    while (zip.readUInt32LE(at) === 0x04034b50) {
      const size = zip.readUInt32LE(at + 18);
      const nameLen = zip.readUInt16LE(at + 26);
      const name = zip.toString('utf8', at + 30, at + 30 + nameLen);
      const start = at + 30 + nameLen + zip.readUInt16LE(at + 28);
      files[name] = zlib.inflateRawSync(zip.subarray(start, start + size));
      at = start + size;
    }
    return files;
  };
  const src = [];
  const walk = (dir, rel = '') => { for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) { const p = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(dir, p); else src.push(p); } };
  walk(path.join(root, 'extension'));
  const read = (f) => fs.readFileSync(path.join(root, 'extension', f));

  // Chrome: one folder, with the Chrome manifest (a service worker) and not the Firefox one.
  const r = await fetch(`${base('open')}/downloads/unraid-home-bookmarks.zip`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/zip');
  const files = unzip(Buffer.from(await r.arrayBuffer()));
  for (const f of src.filter((x) => x !== 'manifest.firefox.json')) assert.ok(files[`unraid-home-bookmarks/${f}`]?.equals(read(f)), f);
  assert.equal(files['unraid-home-bookmarks/manifest.firefox.json'], undefined);
  const cm = JSON.parse(files['unraid-home-bookmarks/manifest.json']);
  assert.equal(cm.manifest_version, 3);
  assert.equal(cm.background.service_worker, 'background.js');

  // Firefox: the files at the top, manifest.firefox.json as the manifest (background scripts, a gecko id).
  const x = await fetch(`${base('open')}/downloads/unraid-home-bookmarks.xpi`);
  assert.equal(x.status, 200);
  assert.equal(x.headers.get('content-type'), 'application/x-xpinstall');
  assert.match(x.headers.get('content-disposition'), /^inline/);
  const xf = unzip(Buffer.from(await x.arrayBuffer()));
  for (const f of src.filter((n) => !n.startsWith('manifest'))) assert.ok(xf[f]?.equals(read(f)), f);
  assert.ok(xf['manifest.json'].equals(read('manifest.firefox.json')));
  const fm = JSON.parse(xf['manifest.json']);
  assert.deepEqual(fm.background.scripts, ['sync.js', 'background.js']);
  assert.equal(fm.browser_specific_settings.gecko.id, 'unraid-home-bookmarks@rcodehub');
  assert.equal(fm.version, cm.version); // the two stay in step
  // Firefox would otherwise turn every http:// request into https://, and a home-network homepage is http.
  assert.ok(fm.content_security_policy && !/upgrade-insecure-requests/.test(fm.content_security_policy.extension_pages));
  // Firefox updates it by itself from the file the release workflow publishes.
  assert.equal(fm.browser_specific_settings.gecko.update_url, 'https://github.com/rcodehub/unraid-home/releases/download/bookmarks-extension/updates.json');
});

test('extension updates: the list says which version is here, and older installs show on the page', async () => {
  const c = client(base('open'));
  const latest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'manifest.json'), 'utf8')).version;
  let r = await c('GET', '/api/bookmarks');
  assert.deepEqual(r.json.extension, { version: latest, zip: '/downloads/unraid-home-bookmarks.zip', xpi: '/downloads/unraid-home-bookmarks.xpi' });
  let home = (await c('GET', '/api/home')).json;
  assert.equal(home.extensionVersion, latest);
  assert.deepEqual(home.extensionUpdates, []);
  // An older Firefox install syncs: listed as out of date (with its address). Nonsense is ignored.
  await c('GET', '/api/bookmarks?ext=1.0.0&browser=firefox');
  await c('GET', '/api/bookmarks?ext=<b>&browser=firefox');
  await c('GET', '/api/bookmarks?ext=0.1.0&browser=netscape');
  home = (await c('GET', '/api/home')).json;
  assert.deepEqual(home.extensionUpdates.map((e) => [e.browser, e.version, e.ip]), [['firefox', '1.0.0', '127.0.0.1']]);
  // Once it is up to date (or newer, from GitHub before the container is updated), it's dropped.
  await c('GET', `/api/bookmarks?ext=${latest}&browser=firefox`);
  await c('GET', '/api/bookmarks?ext=99.0.0&browser=chrome');
  assert.deepEqual((await c('GET', '/api/home')).json.extensionUpdates, []);
  // Not over the internet.
  r = await c('GET', '/api/home', undefined, { 'X-Forwarded-For': '203.0.113.9' });
  if (r.json) assert.ok(!r.json.extensionVersion && !(r.json.extensionUpdates || []).length);
});

test('address details: registry record, reverse DNS and what the history saw, home network only', async () => {
  // A stand-in for rdap.org, answering like ARIN does for an Amazon address.
  const http = require('node:http');
  let asked = [];
  const rdapJson = {
    objectClassName: 'ip network', handle: 'NET-13-212-0-0-2', name: 'AMAZON-SIN', type: 'ALLOCATION', port43: 'whois.arin.net',
    startAddress: '13.212.0.0', endAddress: '13.213.255.255', cidr0_cidrs: [{ v4prefix: '13.212.0.0', length: 15 }],
    events: [{ eventAction: 'registration', eventDate: '2020-04-28T19:38:26-04:00' }, { eventAction: 'last changed', eventDate: '2021-02-10T09:46:03-05:00' }],
    entities: [{
      roles: ['registrant'], handle: 'ADSS-3',
      vcardArray: ['vcard', [['version', {}, 'text', '4.0'], ['fn', {}, 'text', 'Amazon Data Services Singapore'], ['adr', { label: 'PO Box 482\nSingapore\n049481\nSingapore' }, 'text', ['', '', '', '', '', '', '']], ['kind', {}, 'text', 'org']]],
      entities: [{ roles: ['abuse'], handle: 'AEA8-ARIN', vcardArray: ['vcard', [['fn', {}, 'text', 'Amazon EC2 Abuse'], ['email', {}, 'text', 'trustandsafety@support.aws.com'], ['tel', { type: ['work', 'voice'] }, 'text', '+1-206-555-0000']]] }],
    }],
  };
  const rdapSrv = http.createServer((req, res) => {
    asked.push(req.url);
    if (req.url === '/ip/13.213.9.122') { res.writeHead(200, { 'Content-Type': 'application/rdap+json' }); res.end(JSON.stringify(rdapJson)); return; }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => rdapSrv.listen(18666, '127.0.0.1', r));
  try {
    start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18667', CONFIG_DIR: path.join(tmp, 'ipinfo'), PASSWORD: PW, RDAP_URL: 'http://127.0.0.1:18666/ip/' });
    await waitFor('http://127.0.0.1:18667/api/health');
    const c = client('http://127.0.0.1:18667');
    // Some history from the address, through the tunnel: a wrong password, a sign-in, then a scan.
    const outside = { 'X-Forwarded-For': '13.213.9.122', 'CF-IPCountry': 'SG' };
    const o = client('http://127.0.0.1:18667');
    await o('POST', '/api/login', { password: 'wrong wrong wrong' }, outside);
    assert.equal((await o('POST', '/api/login', { password: PW }, outside)).status, 200);
    assert.equal((await o('GET', '/wp-login.php', undefined, outside)).status, 404);

    const r = await c('GET', '/api/ipinfo?ip=13.213.9.122');
    assert.equal(r.status, 200);
    assert.equal(r.json.public, true);
    assert.equal(r.json.rdap.name, 'AMAZON-SIN');
    assert.equal(r.json.rdap.org, 'Amazon Data Services Singapore');
    assert.equal(r.json.rdap.abuseEmail, 'trustandsafety@support.aws.com');
    assert.deepEqual(r.json.rdap.cidrs, ['13.212.0.0/15']);
    assert.equal(r.json.rdap.registry, 'ARIN');
    assert.equal(r.json.rdap.range, '13.212.0.0 – 13.213.255.255');
    assert.ok(Array.isArray(r.json.rdns));
    const seen = r.json.seen;
    assert.ok(seen.total >= 3, JSON.stringify(seen));
    assert.ok(seen.kinds.some((k) => k.name === 'probe'));
    assert.ok(seen.kinds.some((k) => k.name === 'login_fail'));
    assert.ok(seen.paths.some((p) => p.name === '/wp-login.php'));
    assert.deepEqual(seen.countries.map((x) => x.name), ['SG']);
    assert.ok(seen.first && seen.last);

    // Asked again: answered from the cache, not the registry.
    asked = [];
    assert.equal((await c('GET', '/api/ipinfo?ip=13.213.9.122')).status, 200);
    assert.deepEqual(asked, []);
    // An address on your own network is never sent anywhere.
    const lan = await c('GET', '/api/ipinfo?ip=192.168.1.20');
    assert.equal(lan.json.public, false);
    assert.equal(lan.json.rdap, undefined);
    assert.deepEqual(asked, []);
    // A registry with no record says so, without failing the popup.
    const none = await c('GET', '/api/ipinfo?ip=8.8.4.4');
    assert.equal(none.status, 200);
    assert.equal(none.json.rdap, null);
    assert.match(none.json.rdapError, /No registry/);
    // Not an address; and not from outside.
    assert.equal((await c('GET', '/api/ipinfo?ip=example.com')).status, 400);
    assert.equal((await c('GET', '/api/ipinfo?ip=1.2.3.4', undefined, { 'X-Forwarded-For': '203.0.113.9' })).status, 401);
  } finally {
    rdapSrv.close();
  }
});

test('security overview, lockouts you can lift, and the paged activity log', async () => {
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18668', CONFIG_DIR: path.join(tmp, 'secview'), PASSWORD: PW, LOGIN_MAX_ATTEMPTS: '2', REMOTE_DOMAIN: 'example.com' });
  await waitFor('http://127.0.0.1:18668/api/health');
  const c = client('http://127.0.0.1:18668');
  const from = (ip, cc) => ({ 'X-Forwarded-For': ip, 'CF-IPCountry': cc });
  // An attacker: two wrong passwords from one address, which locks it out.
  const bad = client('http://127.0.0.1:18668');
  await bad('POST', '/api/login', { password: 'wrong wrong wrong' }, from('198.51.100.7', 'RU'));
  await bad('POST', '/api/login', { password: 'wrong wrong wrong' }, from('198.51.100.7', 'RU'));
  // Someone who signs in properly from outside, then opens the page.
  const me = client('http://127.0.0.1:18668');
  assert.equal((await me('POST', '/api/login', { password: PW }, from('203.0.113.50', 'US'))).status, 200);
  assert.equal((await me('GET', '/', undefined, from('203.0.113.50', 'US'))).status, 200);
  // Lots of page loads from home, to page through.
  for (let i = 0; i < 60; i++) await c('GET', '/');

  const o = (await c('GET', '/api/security/overview?days=7')).json;
  const check = (id) => o.checks.find((x) => x.id === id);
  assert.equal(check('login').state, 'good');
  assert.equal(check('edits').state, 'good');
  assert.equal(check('twofa').state, 'warn');   // exposed (a main domain is set) and no authenticator
  assert.equal(check('alerts').state, 'warn');  // exposed and no alert channel
  for (const x of o.checks) { assert.ok(['good', 'warn', 'bad', 'info'].includes(x.state)); assert.ok(x.title && x.detail); }
  assert.deepEqual(o.lockouts.map((l) => l.key), ['198.51.100.7']);
  assert.ok(o.stats.totals.loginFail >= 1 && o.stats.totals.lockout >= 1, JSON.stringify(o.stats.totals));
  assert.equal(o.stats.offenders[0].ip, '198.51.100.7');
  assert.equal(o.stats.offenders[0].country, 'RU');
  assert.deepEqual(o.stats.signins.map((s) => [s.ip, s.country, s.count]), [['203.0.113.50', 'US', 1]]);
  assert.equal(o.stats.signins[0].methods.password, 1);

  // Lift the lockout; then it's gone, and lifting it again says so.
  const u = await c('POST', '/api/security/unlock', { key: '198.51.100.7' });
  assert.equal(u.status, 200);
  assert.deepEqual(u.json.lockouts, []);
  assert.equal((await c('POST', '/api/security/unlock', { key: '198.51.100.7' })).status, 404);

  // The log: blocked only, allowed only, internet only, and paging that ends.
  const page = (q) => c('GET', `/api/analytics/events?${q}`).then((r) => r.json);
  const blocked = await page('filter=blocked');
  assert.ok(blocked.events.length >= 2 && blocked.events.every((e) => ['login_fail', 'lockout', 'probe'].includes(e.kind) || e.kind.startsWith('blocked_')));
  const allowedOut = await page('filter=allowed&internet=1');
  assert.ok(allowedOut.events.some((e) => e.kind === 'login_ok' && e.ip === '203.0.113.50'));
  assert.ok(allowedOut.events.every((e) => e.remote));
  // Home page loads, 25 at a time: newest first, no repeats, and a cursor until the end.
  const seen = [];
  let cursor = '';
  for (let n = 0; n < 10; n++) {
    const p = await page(`filter=allowed&limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    seen.push(...p.events);
    if (!p.next) break;
    cursor = p.next;
  }
  assert.ok(seen.filter((e) => e.kind === 'visit' && !e.remote).length >= 60);
  const stamps = seen.map((e) => e.t);
  assert.deepEqual([...stamps].sort().reverse(), stamps);
  // Not from outside.
  assert.equal((await c('GET', '/api/security/overview', undefined, from('203.0.113.9', 'US'))).status, 401);
  assert.equal((await c('GET', '/api/analytics/events', undefined, from('203.0.113.9', 'US'))).status, 401);
});

test('the dashboard itself: first in the bookmarks, its own row on the Proxies page, never added or removed in bulk', async () => {
  const c = client(base('open'));
  let home = (await c('GET', '/api/home')).json;
  assert.ok(!home.apps.some((a) => a.id === 'unraid-home'), 'its tile is off by default');
  assert.ok(home.dashboard && /^http:\/\/\[HOST\]:8484\/$/.test(home.dashboard.url), JSON.stringify(home.dashboard));
  assert.equal(home.dashboard.name, home.title);
  assert.equal(home.dashboard.internet, '', 'no proxy host yet, so no internet address');
  let b = (await c('GET', '/api/bookmarks')).json;
  assert.equal(b.items[0].dashboard, true);
  assert.equal(b.items[0].name, home.title);
  assert.match(b.items[0].home, /^http:\/\/[^/]+:8484\/$/);
  assert.equal(b.items.filter((i) => i.dashboard).length, 1);

  // Proxies page: listed as this homepage; neither the timer nor Add all missing creates it.
  const mine = async () => (await c('POST', '/api/npm/plan', {})).json;
  let p = await mine();
  let me = p.rows.find((r) => r.id === 'unraid-home');
  assert.ok(me && me.self === true && me.status === 'new' && me.auto === false, JSON.stringify(me));
  assert.equal((await c('POST', '/api/npm/sync', {})).status, 200);
  assert.equal((await mine()).rows.find((r) => r.id === 'unraid-home').status, 'new');

  // A host of your own that forwards to it (by container name, as on Unraid) is its host, under its own
  // name: not "no container uses this", and it is the dashboard's internet address.
  const domain = me.domain.replace(/^unraid-home\./, '');
  const tok = (await (await fetch('http://127.0.0.1:18605/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'admin@example.com', secret: 'changeme' }) })).json()).token;
  const made = await fetch('http://127.0.0.1:18605/api/nginx/proxy-hosts', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ domain_names: [`dash.${domain}`], forward_scheme: 'http', forward_host: 'unraid-home', forward_port: 8080 }) });
  assert.equal(made.status, 201);
  p = await mine();
  me = p.rows.find((r) => r.id === 'unraid-home');
  assert.equal(me.status, 'exists');
  assert.equal(me.domain, `dash.${domain}`);
  assert.equal(me.adopted, true);
  assert.ok(!p.rows.some((r) => r.status === 'orphan' && r.domain.includes(`dash.${domain}`)));
  home = (await c('GET', '/api/home')).json;
  assert.equal(home.dashboard.internet, `https://dash.${domain}/`);
  b = (await c('GET', '/api/bookmarks')).json;
  assert.equal(b.items[0].internet, `https://dash.${domain}/`);

  // Remove all leaves it alone; removing it by itself works.
  const hosts = async () => (await (await fetch('http://127.0.0.1:18605/__hosts')).json()).map((h) => h.domain_names[0]);
  const all = await c('POST', '/api/npm/remove', { all: true });
  assert.ok(all.status === 200 || all.status === 400, all.text);
  assert.ok((await hosts()).includes(`dash.${domain}`));
  assert.equal((await c('POST', '/api/npm/remove', { ids: ['unraid-home'] })).status, 200);
  assert.ok(!(await hosts()).includes(`dash.${domain}`));

  // With its tile shown it is an app like the others, and not listed twice.
  assert.equal((await c('PUT', '/api/options', { SHOW_SELF: true })).status, 200);
  home = (await c('GET', '/api/home')).json;
  assert.ok(home.apps.some((a) => a.id === 'unraid-home'));
  assert.equal(home.dashboard, null);
  b = (await c('GET', '/api/bookmarks')).json;
  assert.equal(b.items.filter((i) => i.id === 'unraid-home' || i.dashboard).length, 1);
  assert.equal((await c('PUT', '/api/options', { SHOW_SELF: false })).status, 200);
});

test('bookmarks extension: the dashboard goes at the top of the folder and of each sub-folder', () => {
  const vm = require('node:vm');
  const box = { chrome: { runtime: { getURL: () => 'chrome-extension://abc/', getManifest: () => ({ version: '1.3.0' }) } }, URL };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'extension', 'sync.js'), 'utf8')}\nthis.wanted = wanted;`, box);
  const data = {
    groups: ['Media', 'Tools'],
    items: [
      { id: 'sonarr', name: 'Sonarr', group: 'Media', hidden: false, home: 'http://10.0.0.2:8989/', internet: 'https://sonarr.example.com/' },
      { id: 'grafana', name: 'Grafana', group: 'Tools', hidden: false, home: 'http://10.0.0.2:3001/', internet: '' },
      { id: '', dashboard: true, name: 'Server Home', group: '', hidden: false, home: 'http://10.0.0.2:8484/', internet: '' },
    ],
  };
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(box.wanted(data, { which: 'home', groups: true, hidden: false })), [
    { title: 'Server Home', url: 'http://10.0.0.2:8484/' },
    { title: 'Media', children: [{ title: 'Sonarr', url: 'http://10.0.0.2:8989/' }] },
    { title: 'Tools', children: [{ title: 'Grafana', url: 'http://10.0.0.2:3001/' }] },
  ]);
  assert.deepEqual(plain(box.wanted(data, { which: 'home', groups: false, hidden: false })).map((b) => b.title), ['Server Home', 'Grafana', 'Sonarr']);
  // No internet address for it: it is simply left out of the Internet folder.
  const both = plain(box.wanted(data, { which: 'both', groups: false, hidden: false }));
  assert.deepEqual(both.map((f) => [f.title, f.children.map((b) => b.title)]), [['Home network', ['Server Home', 'Grafana', 'Sonarr']], ['Internet', ['Sonarr']]]);
  data.items[2].internet = 'https://dash.example.com/';
  assert.equal(plain(box.wanted(data, { which: 'internet', groups: true, hidden: false }))[0].url, 'https://dash.example.com/');
});

test('bookmarks extension: an update is noted when the homepage has a newer version', async () => {
  const vm = require('node:vm');
  const store = {};
  const badge = {};
  const api = {
    runtime: { getURL: () => 'moz-extension://abc/', getManifest: () => ({ version: '1.3.0' }) },
    storage: { local: { set: async (o) => Object.assign(store, o), get: async (k) => ({ [k]: store[k] }) } },
    action: { setBadgeText: async ({ text }) => { badge.text = text; }, setBadgeBackgroundColor: async () => {}, setTitle: async ({ title }) => { badge.title = title; } },
  };
  const box = { browser: api, URL };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'extension', 'sync.js'), 'utf8')}\nthis.x = { noteUpdate, setStatus, compareVersions, BROWSER };`, box);
  const { noteUpdate, setStatus, compareVersions, BROWSER } = box.x;
  assert.equal(BROWSER, 'firefox');
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0 && compareVersions('1.3', '1.3.0') === 0 && compareVersions('1.2.9', '1.3.0') < 0);
  const ext = { version: '1.4.0', zip: '/downloads/unraid-home-bookmarks.zip', xpi: '/downloads/unraid-home-bookmarks.xpi' };
  assert.deepEqual({ ...(await noteUpdate({ extension: ext }, 'http://10.0.0.2:8484')) }, { version: '1.4.0', url: 'http://10.0.0.2:8484/downloads/unraid-home-bookmarks.xpi' });
  await setStatus({ ok: true, kind: 'ok', message: 'fine' });
  assert.equal(badge.text, '↑');
  assert.match(badge.title, /1\.4\.0 is available/);
  // A problem still shows first.
  await setStatus({ ok: false, kind: 'setup', message: 'sign in' });
  assert.equal(badge.text, '!');
  // Same or older on the homepage (or an old homepage that doesn't say): nothing waiting.
  for (const d of [{ extension: { ...ext, version: '1.3.0' } }, { extension: { ...ext, version: '1.2.0' } }, {}]) assert.equal(await noteUpdate(d, 'http://x'), null);
  await setStatus({ ok: true, kind: 'ok', message: 'fine' });
  assert.equal(badge.text, '');
});

test('proxy hosts made outside the page are traced to their container, and stand in for its address', async () => {
  const B = 'http://127.0.0.1:18669';
  start('src/server.js', {
    DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18669', CONFIG_DIR: path.join(tmp, 'linked'), AUTH: 'off',
    REMOTE_DOMAIN: 'link.example.org', HOST_IP: '192.168.5.105',
    NPM_URL: 'http://127.0.0.1:18605', NPM_USER: 'admin@example.com', NPM_PASSWORD: 'changeme',
  });
  await waitFor(`${B}/api/health`);
  const c = client(B);
  const tok = (await (await fetch('http://127.0.0.1:18605/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'admin@example.com', secret: 'changeme' }) })).json()).token;
  const add = async (name, host, port) => assert.equal((await fetch('http://127.0.0.1:18605/api/nginx/proxy-hosts', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ domain_names: [`${name}.link.example.org`], forward_scheme: 'http', forward_host: host, forward_port: port }) })).status, 201);
  await add('dash', '192.168.5.105', 3001);   // the server's address and grafana's published port
  await add('tv', '172.17.0.3', 8989);        // sonarr's own bridge address and the port it listens on
  await add('tv2', 'sonarr', 8989);           // sonarr by container name: a second address for it
  await add('backup', '172.17.0.7', 9000);    // backup-worker: no published ports, no web address
  await add('gone', '10.9.9.9', 80);          // nothing here
  const plan = (await c('POST', '/api/npm/plan', {})).json;
  const by = (d) => plan.rows.find((r) => r.domain === `${d}.link.example.org`);
  // Its own address has no host, so the host of your own that forwards to it is its address.
  assert.equal(plan.rows.find((r) => r.id === 'grafana').domain, 'dash.link.example.org');
  assert.equal(by('dash').status, 'exists');
  assert.equal(by('dash').adopted, true);
  assert.equal(plan.rows.find((r) => r.id === 'sonarr').domain, 'tv.link.example.org'); // the oldest of its two
  assert.deepEqual([by('tv2').status, by('tv2').linkedTo, by('tv2').name], ['linked', 'sonarr', 'sonarr']);
  assert.match(by('tv2').detail, /Another address for sonarr.*tv\.link\.example\.org/);
  assert.deepEqual([by('backup').status, by('backup').linkedTo], ['linked', 'backup-worker']);
  assert.match(by('backup').detail, /no web address/);
  assert.equal(by('gone').status, 'orphan');
  assert.equal(plan.counts.orphan, 1);

  // Tiles, the bookmarks list and the internet view use it.
  const home = (await c('GET', '/api/home')).json;
  const grafana = home.apps.find((a) => a.id === 'grafana');
  assert.equal(grafana.remoteUrl, 'https://dash.link.example.org/');
  assert.equal(grafana.internet, true);
  assert.equal((await c('GET', '/api/bookmarks')).json.items.find((i) => i.id === 'sonarr').internet, 'https://tv.link.example.org/');

  // Add all doesn't make a second host for an app that has one under another name.
  assert.equal((await c('POST', '/api/npm/sync', {})).status, 200);
  const names = async () => (await (await fetch('http://127.0.0.1:18605/__hosts')).json()).flatMap((h) => h.domain_names);
  const now = await names();
  assert.ok(!now.includes('grafana.link.example.org') && !now.includes('sonarr.link.example.org'), JSON.stringify(now));

  // Once a host exists under its own name, that wins and the other becomes "another address".
  await add('grafana', 'grafana', 3000);
  const again = (await c('POST', '/api/npm/plan', {})).json;
  assert.equal(again.rows.find((r) => r.id === 'grafana').domain, 'grafana.link.example.org');
  assert.equal(again.rows.find((r) => r.domain === 'dash.link.example.org').status, 'linked');

  // Linked hosts can be removed like ones with no container (Remove all tidies everything up here).
  assert.equal((await c('POST', '/api/npm/remove', { hosts: [by('tv2').hostId] })).status, 200);
  assert.ok(!(await names()).includes('tv2.link.example.org'));
  assert.equal((await c('POST', '/api/npm/remove', { all: true })).status, 200);
  assert.ok(!(await names()).some((d) => d.endsWith('.link.example.org')));
});

test('bookmark order: saved on the server, sent with the list, and never names hidden apps over the internet', async () => {
  const c = client(base('open'));
  let b = (await c('GET', '/api/bookmarks')).json;
  assert.equal(b.items[0].id, '@home', 'the homepage itself has a fixed id to place it by');
  assert.deepEqual(b.order, []);
  assert.equal((await c('PUT', '/api/bookmarks/order', { order: 'plex' })).status, 400);
  // Unknown-looking ids are dropped, repeats kept once.
  const r = await c('PUT', '/api/bookmarks/order', { order: ['unraid', '@home', 'plex', '<b>', 'plex', 42] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.order, ['unraid', '@home', 'plex']);
  b = (await c('GET', '/api/bookmarks')).json;
  assert.deepEqual(b.order, ['unraid', '@home', 'plex']);
  assert.deepEqual((await c('GET', '/api/home')).json.bookmarkOrder, ['unraid', '@home', 'plex']);
  assert.deepEqual((await c('PUT', '/api/bookmarks/order', { order: [] })).json.order, []);

  // Over the internet (signed in): only ids that view shows, and no changing it.
  const B = 'http://127.0.0.1:18664';
  const lan = client(B);
  assert.equal((await lan('PUT', '/api/apps/backup-worker', { hidden: true })).status, 200);
  assert.equal((await lan('PUT', '/api/bookmarks/order', { order: ['backup-worker', '@f2', 'plex', '@f1', '@home'], folders: [{ id: '@f1', name: 'Media', items: ['plex', 'backup-worker'] }, { id: '@f2', name: 'Secret', items: ['backup-worker'] }] })).status, 200);
  const away = { 'X-Forwarded-For': '198.51.100.7' };
  const net = client(B);
  assert.equal((await net('POST', '/api/login', { password: PW }, away)).status, 200);
  const view = (await net('GET', '/api/home', undefined, away)).json;
  assert.ok(!view.apps.some((a) => a.id === 'backup-worker'), 'hidden apps are never sent over the internet');
  assert.deepEqual(view.bookmarkOrder, ['plex', '@f1', '@home']);
  assert.deepEqual(view.bookmarkFolders, [{ id: '@f1', name: 'Media', items: ['plex'] }]);
  assert.equal((await net('PUT', '/api/bookmarks/order', { order: [] }, away)).status, 403);
});

// A small stand-in for the browser's bookmarks, with the bookmarks bar as folder 1. Like a browser, it refuses
// to delete a folder that isn't empty with remove().
function fakeBookmarks() {
  let next = 100;
  const nodes = new Map([['1', { id: '1', title: 'Bar', children: [] }]]);
  const kids = (id) => nodes.get(id).children.map((k) => nodes.get(k));
  const detach = (id) => { for (const n of nodes.values()) if (n.children) n.children = n.children.filter((k) => k !== id); };
  const tree = (id, parentId) => { const n = nodes.get(id); return { id, title: n.title, parentId, ...(n.url ? { url: n.url } : { children: n.children.map((k) => tree(k, id)) }) }; };
  const bookmarks = {
    getChildren: async (id) => kids(id).map((n) => ({ id: n.id, title: n.title, url: n.url, parentId: id, ...(n.url ? {} : { type: 'folder' }) })),
    getSubTree: async (id) => [tree(id)],
    create: async ({ parentId, index, title, url }) => {
      const id = String(next++); nodes.set(id, { id, title, url, ...(url ? {} : { children: [] }) });
      const list = nodes.get(parentId).children; list.splice(index === undefined ? list.length : index, 0, id);
      return { id };
    },
    update: async (id, { title, url }) => { const n = nodes.get(id); if (title !== undefined) n.title = title; if (url !== undefined) n.url = url; },
    move: async (id, { parentId, index }) => { detach(id); const list = nodes.get(parentId).children; list.splice(index === undefined ? list.length : index, 0, id); },
    remove: async (id) => { assert.ok(!(nodes.get(id).children || []).length, 'only empty folders'); detach(id); nodes.delete(id); },
    removeTree: async (id) => { detach(id); nodes.delete(id); },
  };
  // "Plex", "Media[Sonarr,Plex]": what is where, in one line.
  const show = (id = '1') => kids(id).map((n) => (n.url ? n.title : `${n.title}[${show(n.id)}]`)).join(',');
  const find = (title, id = '1') => { for (const n of kids(id)) { if (n.title === title) return n.id; const f = n.children && find(title, n.id); if (f) return f; } return ''; };
  return { bookmarks, kids, show, find };
}
const loadExtension = (bookmarks, names) => {
  const box = { chrome: { runtime: { getURL: () => 'chrome-extension://abc/', getManifest: () => ({ version: '1.4.0' }) }, bookmarks }, URL };
  require('node:vm').runInNewContext(`${fs.readFileSync(path.join(root, 'extension', 'sync.js'), 'utf8')}\nthis.x = { ${names} };`, box);
  return box.x;
};

test('bookmarks extension: follows the homepage order, or keeps the order you arranged in the browser', async () => {
  const vm = require('node:vm');
  const { bookmarks, kids } = fakeBookmarks();
  const box = { chrome: { runtime: { getURL: () => 'chrome-extension://abc/', getManifest: () => ({ version: '1.3.0' }) }, bookmarks }, URL };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'extension', 'sync.js'), 'utf8')}\nthis.x = { wanted, reconcile, layout, arrange };`, box);
  const { wanted, reconcile, layout, arrange } = box.x;
  const item = (id, name, group = 'Apps') => ({ id, name, group, hidden: false, home: `http://10.0.0.2/${id}/`, internet: '' });
  const data = { groups: ['Apps', 'Server'], order: [], items: [{ id: '@home', dashboard: true, name: 'Server Home', group: '', hidden: false, home: 'http://10.0.0.2:8484/', internet: '' }, item('sonarr', 'Sonarr'), item('plex', 'Plex'), item('unraid', 'Unraid', 'Server')] };
  const flat = { which: 'home', groups: false, hidden: false };
  const titles = (list) => JSON.parse(JSON.stringify(list)).map((b) => b.title);
  // No order yet: the homepage, then A to Z. With an order: those first, in that order; the rest A to Z.
  assert.deepEqual(titles(wanted(data, flat)), ['Server Home', 'Plex', 'Sonarr', 'Unraid']);
  data.order = ['unraid', '@home'];
  assert.deepEqual(titles(wanted(data, flat)), ['Unraid', 'Server Home', 'Plex', 'Sonarr']);
  // In group folders the order applies inside each group; the homepage stays above the folders.
  data.order = ['sonarr'];
  const grouped = JSON.parse(JSON.stringify(wanted(data, { ...flat, groups: true })));
  assert.deepEqual(grouped.map((x) => x.title), ['Server Home', 'Apps', 'Server']);
  assert.deepEqual(grouped[1].children.map((x) => x.title), ['Sonarr', 'Plex']);

  // Following the homepage: a bookmark you moved goes back.
  data.order = [];
  const st = () => ({ added: 0, updated: 0, moved: 0, removed: 0 });
  await reconcile('1', wanted(data, flat), st());
  const now = () => kids('1').map((n) => n.title);
  assert.deepEqual(now(), ['Server Home', 'Plex', 'Sonarr', 'Unraid']);
  await bookmarks.move(kids('1')[3].id, { parentId: '1', index: 0 }); // drag Unraid to the top
  let s = st(); await reconcile('1', wanted(data, flat), s);
  assert.deepEqual(now(), ['Server Home', 'Plex', 'Sonarr', 'Unraid']);
  assert.ok(s.moved > 0);
  // Keeping your own order: it stays; a new app is added at the end, a renamed one renamed in place,
  // a removed one removed.
  let was = await arrange('1', layout(data, flat), st(), null); // what a sync that follows the homepage notes down
  await bookmarks.move(kids('1')[3].id, { parentId: '1', index: 0 });
  data.items.push(item('radarr', 'Radarr'));
  data.items.find((i) => i.id === 'plex').name = 'Plex Media';
  data.items = data.items.filter((i) => i.id !== 'sonarr');
  s = st(); was = await arrange('1', layout(data, flat), s, was);
  assert.deepEqual(now(), ['Unraid', 'Server Home', 'Plex Media', 'Radarr']);
  assert.deepEqual([s.added, s.updated, s.moved, s.removed], [1, 1, 0, 1]);
});

test('the image: current Node, Alpine updates, no package managers; CI tests on the same Node and scans with a pinned Trivy', () => {
  const docker = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const base = /^FROM node:(\d+)-alpine$/m.exec(docker);
  assert.ok(base, 'the image is built on an official node:<major>-alpine image');
  // npm and npx are never used at run time (no dependencies; CMD is node itself) and only add vulnerabilities.
  assert.match(docker, /apk upgrade --no-cache/);
  for (const p of ['/usr/local/lib/node_modules', '/usr/local/bin/npm', '/usr/local/bin/npx']) assert.ok(docker.includes(p), `removes ${p}`);
  assert.match(docker, /CMD \["node", "src\/server\.js"\]/);
  const ci = fs.readFileSync(path.join(root, '.github', 'workflows', 'build.yml'), 'utf8');
  assert.equal(/node-version:\s*(\d+)/.exec(ci)[1], base[1], 'the tests run on the Node major the image ships');
  // The scanner is pinned to a commit: trivy-action's tags were once rewritten to malware.
  assert.match(ci, /uses: aquasecurity\/trivy-action@[0-9a-f]{40}\b/);
});

test('tile look: saved, checked, stored as differences only, the same for the internet view but not changeable there', async () => {
  const vm = require('node:vm');
  const box = { state: { data: {} }, document: { getElementById: () => null, querySelectorAll: () => [] } };
  vm.runInNewContext(`${fs.readFileSync(path.join(root, 'public', 'js', 'tiles-ui.js'), 'utf8')}
    this.x = { TILE_DEFAULTS, TILE_PRESETS, tileLookFor, statusWords };`, box);
  const x = box.x;
  const plain = (o) => JSON.parse(JSON.stringify(o));
  const c = client(base('open'));
  const tiles = async () => (await c('GET', '/api/home')).json.tiles;
  const file = path.join(tmp, 'open', 'settings.json');

  assert.deepEqual(await tiles(), {});
  // The page's defaults are the server's: saving them stores nothing. Every ready-made look survives as it is.
  assert.deepEqual((await c('PUT', '/api/tiles', plain(x.TILE_DEFAULTS))).json.tiles, {});
  assert.equal('tiles' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  for (const p of x.TILE_PRESETS) assert.deepEqual((await c('PUT', '/api/tiles', plain({ ...x.TILE_DEFAULTS, ...p.look }))).json.tiles, plain(p.look), p.id);

  // Out-of-range sizes are pulled in, unknown keys dropped, wrong values refused without changing anything.
  assert.deepEqual((await c('PUT', '/api/tiles', { iconSize: 9999, width: 10, nameSize: 1, junk: '<b>' })).json.tiles, { iconSize: 128, width: 80, nameSize: 11 });
  for (const bad of [{ arrange: 'sideways' }, { name: 'yes' }, { iconSize: '64' }, { status: '"><script>' }, { iconBack: 'constructor' }, { borderHex: 'red;}' }, { shadeHex: 'url(x)' }, { shadow: 'big' }, []]) {
    assert.equal((await c('PUT', '/api/tiles', bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await c('PUT', '/api/tiles', { iconSize: 128, width: 80, nameSize: 11, border: 'thick', borderColor: 'custom', borderHex: '#ABC', shadeStrength: 99 })).json.tiles,
    { iconSize: 128, width: 80, nameSize: 11, border: 'thick', borderColor: 'custom', borderHex: '#aabbcc', shadeStrength: 40 });
  await c('PUT', '/api/tiles', { iconSize: 128, width: 80, nameSize: 11 });
  assert.equal((await tiles()).iconSize, 128);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).tiles, { iconSize: 128, width: 80, nameSize: 11 });

  // Over the internet it can't be changed.
  assert.notEqual((await c('PUT', '/api/tiles', { iconSize: 24 }, { 'X-Forwarded-For': '203.0.113.9' })).status, 200);
  assert.equal((await tiles()).iconSize, 128);
  await c('PUT', '/api/tiles', {});
  assert.deepEqual(await tiles(), {});

  // Every layout follows every option; a stacked tile has no right-hand side, so its status goes in the corner.
  const looks = [...x.TILE_PRESETS.map((p) => p.look).filter((l) => Object.keys(l).length), { arrange: 'above', iconSize: 128, name: false, width: 300 },
    { iconSize: 42, nameSize: 22, nameLines: 3, status: 'above', statusText: 'uptime', usage: true, net: true, ports: true, version: true }];
  for (const look of looks) {
    box.state.data.tiles = look;
    const grid = plain(x.tileLookFor('grid'));
    for (const layout of ['list', 'row', 'compact']) assert.deepEqual(plain(x.tileLookFor(layout)), grid, `${layout}: ${JSON.stringify(look)}`);
    if (look.arrange === 'above' && !look.status) assert.equal(grid.status, 'corner');
  }
  // Nothing chosen: Compact has its own small tiles. The small print can still be added to them.
  box.state.data.tiles = {};
  assert.equal(x.tileLookFor('compact').iconSize, 28);
  assert.equal(x.tileLookFor('list').iconSize, 42);
  box.state.data.tiles = { ports: true };
  assert.deepEqual([x.tileLookFor('compact').iconSize, x.tileLookFor('compact').ports], [28, true]);
  box.state.data.tiles = {};

  // The words: trouble is always named, and without Docker's text (the internet view) only the state is said.
  const w = (state, status, health) => x.statusWords({ state, status, health }, 'uptime');
  assert.equal(w('running', 'Up 3 days (healthy)', 'healthy'), 'Up 3 days');
  assert.equal(w('running', 'Up About an hour'), 'Up about an hour');
  assert.equal(w('exited', 'Exited (137) 2 days ago'), 'Stopped 2 days ago');
  assert.equal(w('running', 'Up 1 hour (unhealthy)', 'unhealthy'), 'Unhealthy');
  assert.equal(w('running', ''), 'Running');
});

test('an empty page keeps its tab at home, in and out of Edit mode, but not over the internet', () => {
  const src = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const fn = /^function renderTabs\([\s\S]*?^}/m.exec(src)[0];
  const el = (tag, cls, text) => ({ text, hidden: false, kids: [], classList: { add() {} }, setAttribute() {}, addEventListener() {}, append(k) { this.kids.push(k); }, replaceChildren() { this.kids = []; } });
  const tabs = (remote, edit) => {
    const nav = el();
    const state = { page: 'Work', query: '', edit, data: { remote } };
    require('node:vm').runInNewContext(`${fn}\nrenderTabs(['Home', 'Work'], true, ['Apps'], new Map([['Apps', [1]]]), () => 'Home');`, { $: () => nav, el, state, Map, tabDrop() {} });
    return nav.kids.filter((b) => !b.hidden).map((b) => b.text);
  };
  assert.deepEqual(tabs(false, false), ['Home', 'Work']);
  assert.deepEqual(tabs(false, true), ['Home', 'Work']);
  assert.deepEqual(tabs(true, false), ['Home']);
});

test('docker insights: figures, problems, activity and disk are told right', () => {
  const x = require('../src/insights');
  const st = (at, cpu, sys, rx) => x.reading({ read: new Date(at).toISOString(), cpu_stats: { cpu_usage: { total_usage: cpu }, system_cpu_usage: sys }, memory_stats: { usage: 300, stats: { inactive_file: 100 } }, networks: { a: { rx_bytes: rx, tx_bytes: 0 }, b: { rx_bytes: 0, tx_bytes: 0 } } });
  const a = st(1e12, 0, 0, 0);
  assert.deepEqual(x.between(a, st(1e12 + 2000, 50, 1000, 4000)), { cpu: 5, mem: 200, rx: 2000, tx: 0 });
  assert.deepEqual(x.between(null, a), { cpu: null, mem: 200, rx: null, tx: null });
  assert.equal(x.between(st(1e12, 50, 100, 9000), st(1e12 + 1000, 10, 200, 5)).rx, null); // restarted in between: counters start again
  assert.equal(x.reading({ cpu_stats: {}, memory_stats: {} }), null);

  const now = Date.parse('2026-12-21T12:00:00Z');
  const p = (o, i) => { const r = x.problemOf({ id: 'a', name: 'A', status: '', health: '', ...o }, i, now); return r && r.kind; };
  const ins = (o) => ({ restarts: 0, oom: false, exitCode: 0, started: '2026-12-21T11:00:00Z', finished: 'f', ...o });
  assert.equal(p({ state: 'running' }, ins()), null);
  assert.equal(p({ state: 'running', health: 'unhealthy' }, null), 'unhealthy');
  assert.equal(p({ state: 'running' }, ins({ restarts: 3 })), 'restarts');
  assert.equal(p({ state: 'running' }, ins({ restarts: 9, started: '2026-12-10T11:00:00Z' })), null); // settled down since
  assert.equal(p({ state: 'exited', status: 'Exited (143) 1 hour ago' }, null), null); // stopped by someone
  assert.equal(p({ state: 'exited', status: 'Exited (1) 1 hour ago' }, null), 'crash');
  assert.equal(p({ state: 'exited' }, ins({ exitCode: 137 })), null);
  assert.equal(p({ state: 'exited' }, ins({ exitCode: 137, oom: true })), 'oom');

  const ev = (t, name, what, code) => ({ t: t * 1000, name, what, ...(what === 'die' ? { code } : {}) });
  const say = (...l) => x.tellActivity(l).map((e) => e.text);
  assert.deepEqual(say(ev(0, 'a', 'die', 0), ev(1, 'a', 'destroy'), ev(2, 'a', 'create'), ev(3, 'a', 'start')), ['Updated or changed']);
  assert.deepEqual(say(ev(0, 'a', 'die', 143), ev(5, 'a', 'start')), ['Restarted']);
  assert.deepEqual(say(ev(0, 'a', 'start'), ev(500, 'a', 'die', 1)), ['Stopped with an error (code 1)', 'Started']);
  assert.deepEqual(say(ev(0, 'a', 'oom'), ev(0, 'a', 'die', 137)), ['Ran out of memory']);

  assert.deepEqual(x.tellDisk({ LayersSize: 10, Images: [{ Containers: 0, Size: 5, SharedSize: 2 }, { Containers: 1, Size: 9 }] })[0], { id: 'images', label: 'Images', size: 10, unused: 3 });
  assert.deepEqual(x.tellDisk({ ImageUsage: { TotalSize: 10, Reclaimable: 3 } })[0], { id: 'images', label: 'Images', size: 10, unused: 3 });
  assert.equal(x.plainLog(Buffer.from('plain \u001b[31mred\u001b[0m\n')), 'plain red\n');
});

test('docker details: each part has its switch, no environment, nothing over the internet', async () => {
  const c = client(base('open')), away = { 'X-Forwarded-For': '203.0.113.9' };
  const opt = (o) => c('PUT', '/api/options', { options: o });
  const over = (await c('GET', '/api/docker/overview')).json;
  const s = over.usage.find((u) => u.id === 'sonarr');
  assert.ok(Math.abs(s.cpu - 5) < 1.5, `cpu ${s.cpu}`);
  assert.equal(s.mem, 150e6);
  assert.ok(s.rx > 1.5e6 && s.rx < 2.5e6, `rx ${s.rx}`);
  assert.equal(over.usage.find((u) => u.id === 'plex').rx, null); // host networking
  assert.deepEqual(over.attention.map((p) => `${p.id} ${p.kind}`).sort(), ['radarr crash', 'sonarr restarts']);
  assert.ok(over.activity.items.some((e) => e.name === 'sonarr' && e.text === 'Restarted'));
  assert.equal(over.disk, null); // only when asked for
  assert.equal((await c('GET', '/api/docker/disk')).json.rows[0].unused, 2e9);

  const d = await c('GET', '/api/docker/app/sonarr');
  assert.equal(d.status, 200);
  assert.equal(d.text.includes('do-not-show'), false);
  assert.equal(d.json.ports.length, 1);
  assert.equal(d.json.folders[0].from, '/mnt/user/appdata/sonarr');
  assert.equal((await c('GET', '/api/docker/app/..%2F..%2Finfo')).status, 404);

  // The log is off until it is turned on.
  assert.equal(d.json.logs, false);
  assert.equal((await c('GET', '/api/docker/logs/sonarr')).status, 403);
  await opt({ DOCKER_LOGS: true });
  assert.equal((await c('GET', '/api/docker/logs/sonarr')).json.log, 'hello from sonarr\n');

  await opt({ DOCKER_LOGS: null, DOCKER_TOP: false, DOCKER_ATTENTION: false, DOCKER_ACTIVITY: false, DOCKER_DISK: false, DOCKER_DETAILS: false });
  const off = (await c('GET', '/api/docker/overview')).json;
  assert.deepEqual([off.usage, off.attention, off.activity, off.disk], [null, null, null, null]);
  for (const u of ['disk', 'app/sonarr']) assert.equal((await c('GET', `/api/docker/${u}`)).status, 403, u);
  assert.equal((await c('GET', '/api/home')).json.docker.attention, null);
  await opt({ DOCKER_TOP: null, DOCKER_ATTENTION: null, DOCKER_ACTIVITY: null, DOCKER_DISK: null, DOCKER_DETAILS: null });

  for (const u of ['overview', 'usage', 'disk', 'app/sonarr', 'logs/sonarr']) assert.notEqual((await c('GET', `/api/docker/${u}`, undefined, away)).status, 200, u);
  const out = await c('GET', '/api/home', undefined, away);
  if (out.status === 200) { assert.equal(out.json.docker, null); for (const a of out.json.apps) for (const k of ['usage', 'ports', 'version', 'imageCreated']) assert.equal(k in a, false, k); }
});

test('tailnet: addresses from Unraid and TSDProxy labels, and the tailnet name as people paste it', () => {
  const t = require('../src/tailnet');
  const url = (L, name = 'My_App', tail = 'tail1.ts.net') => t.urlOf(t.fromLabels(L, name), tail);
  const un = (webui) => ({ 'net.unraid.docker.tailscale.hostname': 'Agent-DVR', 'net.unraid.docker.tailscale.webui': webui });
  assert.equal(url(un('https://[hostname][magicdns]/web?x=1')), 'https://agent-dvr.tail1.ts.net/web?x=1');
  assert.equal(url(un('http://[noserve]:[PORT:8090]/ui')), 'http://agent-dvr.tail1.ts.net:8090/ui');
  assert.equal(url({ 'net.unraid.docker.tailscale.hostname': 'x' }), 'https://x.tail1.ts.net/');
  assert.equal(url(un('javascript:alert(1)')), '');
  assert.equal(url({ 'tsdproxy.enable': 'true' }), 'https://my-app.tail1.ts.net/');
  assert.equal(url({ 'tsdproxy.enable': 'true', 'tsdproxy.name': 'movies', 'tsdproxy.port.1': '80/http:80/http', 'tsdproxy.port.2': '443/https:8123/http' }), 'https://movies.tail1.ts.net/');
  assert.equal(url({ 'tsdproxy.enable': 'true', 'tsdproxy.name': 'm', 'tsdproxy.port.1': '81/http:80/http' }), 'http://m.tail1.ts.net:81/');
  assert.equal(url({ 'tsdproxy.enable': 'false', 'tsdproxy.name': 'm' }), '');
  assert.equal(url({}), '');
  assert.equal(url({ 'tsdproxy.enable': 'true' }, 'a', ''), ''); // no name, no guess
  assert.equal(url({ 'homepage.tailnet-url': 'http://100.70.1.2:80/' }, 'a', ''), 'http://100.70.1.2:80/');
  for (const [a, b] of [['tail1.ts.net', 'tail1.ts.net'], [' https://Plex.tail1.ts.net/web ', 'tail1.ts.net'], ['.tail1.ts.net.', 'tail1.ts.net'], ['net.example.com', 'net.example.com'], ['tail1', ''], ['ts.net', ''], ['a b.c', ''], ['', '']]) assert.equal(t.cleanTailnet(a), b, a);
  assert.deepEqual(['100.64.0.1', '100.127.9.9', '100.128.0.1', '192.168.1.2', 'fd7a:115c:a1e0::5', '', undefined].map(t.fromTailnet), [true, true, false, false, true, false, false]);
});

test('tailnet: links appear once the name is known, can be set per tile, and stay behind the password over the internet', async () => {
  const c = client(base('open'));
  const home = async () => (await c('GET', '/api/home')).json;
  const app = async (id) => (await home()).apps.find((a) => a.id === id);
  const opt = (o) => c('PUT', '/api/options', { options: o });
  let h = await home();
  assert.equal(h.tailnet.needsName, 2);
  assert.equal((await app('sonarr')).tailnetUrl, '');
  await opt({ TAILNET_NAME: 'https://tower.tail1.ts.net' });
  h = await home();
  assert.deepEqual([h.tailnet.needsName, h.tailnet.here], [0, false]);
  assert.equal((await app('sonarr')).tailnetUrl, 'https://tv.tail1.ts.net/');
  assert.equal((await app('radarr')).tailnetUrl, 'https://radarr.tail1.ts.net/');
  assert.equal('tail' in (await app('radarr')), false);

  assert.equal((await c('PUT', '/api/apps/radarr', { tailnetUrl: 'ftp://x' })).status, 400);
  await c('PUT', '/api/apps/radarr', { tailnetUrl: 'http://100.70.1.2:7878/' });
  assert.equal((await app('radarr')).tailnetUrl, 'http://100.70.1.2:7878/');
  await c('PUT', '/api/apps/radarr', { tailnetUrl: '-' });
  assert.equal((await app('radarr')).tailnetUrl, '');
  await c('PUT', '/api/apps/radarr', {});

  const out = await c('GET', '/api/home', undefined, { 'X-Forwarded-For': '100.70.1.9' });
  assert.equal(out.text.includes('tail1.ts.net'), false); // through a proxy and not signed in
  await opt({ TAILNET_LINKS: false });
  h = await home();
  assert.equal(h.tailnet, null);
  assert.equal(h.apps.some((a) => a.tailnetUrl), false);
  await opt({ TAILNET_LINKS: null, TAILNET_NAME: null });
});

test('open apps by: what there is to choose from, and where the page starts', () => {
  const src = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const code = src.slice(src.indexOf('const onServer = '), src.indexOf('const allItems = '));
  const run = (hostname, d, choices = {}, edit = false) => {
    const box = { location: { hostname }, localStorage: { getItem: (k) => choices[k] || null }, state: { edit } };
    require('node:vm').runInNewContext(`${code}\nthis.out = (d) => ({ modes: linkModes(d), mode: linkMode(d), urls: itemsBy(d, linkMode(d)).map((i) => i.url) });`, box);
    return JSON.parse(JSON.stringify(box.out(d)));
  };
  const a = { url: 'http://[HOST]:1/', remoteUrl: 'https://a.example.com', internet: true, tailnetUrl: 'https://a.t.ts.net/' }, b = { url: 'http://[HOST]:2/', remoteUrl: 'https://b.example.com', internet: false };
  const lan = { remote: false, homeInternetLinks: true, tailnet: { here: false }, apps: [a, b], links: [] };
  assert.deepEqual(run('192.168.1.5', lan), { modes: ['home', 'tailnet', 'internet'], mode: 'home', urls: [a.url, b.url] });
  assert.deepEqual(run('192.168.1.5', lan, { 'uh-linkmode-home': 'internet' }).urls, [a.remoteUrl]); // b has no working one
  assert.equal(run('192.168.1.5', lan, { 'uh-linkmode-home': 'internet' }, true).mode, 'home'); // editing shows every tile
  assert.equal(run('tower.t.ts.net', lan, { 'uh-linkmode-home': 'home' }).mode, 'tailnet');
  assert.deepEqual(run('192.168.1.5', { ...lan, homeInternetLinks: false, tailnet: null }, { 'uh-linkmode-home': 'internet' }), { modes: ['home'], mode: 'home', urls: [a.url, b.url] });
  const away = { remote: true, remoteLinks: { lan: true, home: false }, tailnet: null, apps: [{ url: a.remoteUrl, internet: true, lanUrl: 'http://192.168.1.5:1/' }], links: [] };
  assert.deepEqual(run('home.example.com', away), { modes: ['home', 'internet'], mode: 'internet', urls: [a.remoteUrl] });
  assert.equal(run('home.example.com', { ...away, remoteLinks: { lan: true, home: true } }).mode, 'home');
  assert.deepEqual(run('home.example.com', { ...away, remoteLinks: { lan: false } }).modes, ['internet']);
  assert.deepEqual(run('home.example.com', { ...away, remoteLinks: null, apps: [] }), { modes: ['internet'], mode: 'internet', urls: [] });
  assert.deepEqual(run('home.example.com', { ...away, apps: [{ url: '', internet: false, lanUrl: 'http://192.168.1.5:2/' }] }), { modes: ['home'], mode: 'home', urls: ['http://192.168.1.5:2/'] });
});

test('Proxies page: ticks survive a fresh list, and select none stays none', () => {
  const src = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const code = src.slice(src.indexOf('const npmTickable = '), src.indexOf('// kind: plan (check)'));
  const box = { npmState: { picked: new Set(), seen: null, cleared: false } };
  require('node:vm').runInNewContext(`${code}\nthis.go = npmTicks;`, box);
  const row = (id, o) => ({ id, status: 'new', ...o });
  const rows = [row('a'), row('b'), row('c'), row('hid', { hidden: true }), row('off', { off: true }), row('me', { self: true }), row('there', { status: 'exists' })];
  const go = (l) => { box.go(l); return [...box.npmState.picked].sort().join(); };
  assert.equal(go(rows), 'a,b,c');
  box.npmState.picked.delete('b');
  assert.equal(go(rows), 'a,c');
  assert.equal(go([...rows.slice(1), row('fresh')]), 'c,fresh'); // a was created; a new app starts ticked
  assert.equal(go(rows.map((r) => (r.id === 'there' ? row('there') : r))), 'c'); // its host was just removed: not ticked to put it back
  box.npmState.picked = new Set(); box.npmState.cleared = true;
  assert.equal(go([...rows, row('fresh2')]), '');
});

test('change password: a generated one can be changed after signing in, one from the template cannot', async () => {
  const dir = path.join(tmp, 'pwchange');
  const p = spawn(process.execPath, [path.join(root, 'src/server.js')], {
    env: { ...process.env, DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18670', CONFIG_DIR: dir, PASSWORD: '' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  procs.push(p);
  let log = '';
  p.stdout.on('data', (b) => { log += b; });
  await waitFor('http://127.0.0.1:18670/api/health');
  const first = /password is\s+(\S+)/.exec(log)[1];
  const c = client('http://127.0.0.1:18670'), next = 'a brand new phrase';
  const auth = async () => (await c('GET', '/api/home')).json.auth;

  // let in from home without signing in: Settings offers to sign in, and the server refuses the change
  let a = await auth();
  assert.deepEqual([a.loginOn, a.canChangePassword, a.passwordFromEnv], [true, false, false]);
  assert.equal((await c('POST', '/api/password', { current: first, next })).status, 403);

  assert.equal((await c('POST', '/api/login', { password: first })).status, 200);
  a = await auth();
  assert.equal(a.canChangePassword, true);
  assert.equal((await c('POST', '/api/password', { current: 'not the password', next })).status, 401);
  assert.equal((await c('POST', '/api/password', { current: first, next })).status, 200);
  const other = client('http://127.0.0.1:18670');
  assert.equal((await other('POST', '/api/login', { password: first })).status, 401);
  assert.equal((await other('POST', '/api/login', { password: next })).status, 200);

  // set in the template: the page is told so at home, and nothing about it over the internet
  const t = client(base('auth'));
  assert.equal((await t('POST', '/api/login', { password: PW })).status, 200);
  a = (await t('GET', '/api/home')).json.auth;
  assert.deepEqual([a.canChangePassword, a.passwordFromEnv], [false, true]);
  assert.equal((await t('POST', '/api/password', { current: PW, next })).status, 400);
  const far = { 'X-Forwarded-For': '203.0.113.77' }, w = client(base('auth'));
  assert.equal((await w('POST', '/api/login', { password: PW }, far)).status, 200);
  assert.equal((await w('GET', '/api/home', undefined, far)).json.auth.passwordFromEnv, false);
});

test('bookmark folders: saved on the server and sent to the extension', async () => {
  const c = client(base('open'));
  const put = (body, h) => c('PUT', '/api/bookmarks/order', body, h);
  const file = path.join(tmp, 'open', 'settings.json');
  const media = { id: '@fm3dia', name: '  Media \n stuff ', items: ['plex', 'plex', '@home', '../etc', 'backup-worker'] };
  let r = await put({ order: ['@home', '@fm3dia', '@fgone', 'plex'], folders: [media, { id: '@f2', name: 'Two', items: ['plex', 'sonarr'] }] });
  assert.equal(r.status, 200);
  // One folder per app, tidy names, only real ids; a folder that isn't there leaves the order.
  const saved = [{ id: '@fm3dia', name: 'Media stuff', items: ['plex', 'backup-worker'] }, { id: '@f2', name: 'Two', items: ['sonarr'] }];
  assert.deepEqual(r.json.folders, saved);
  assert.deepEqual(r.json.order, ['@home', '@fm3dia', 'plex']);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).bookmarkFolders, saved);
  assert.deepEqual((await c('GET', '/api/home')).json.bookmarkFolders, saved);
  assert.deepEqual((await c('GET', '/api/bookmarks')).json.folders, saved);
  // Just the order: the folders stay.
  assert.deepEqual((await put({ order: [] })).json.folders, saved);
  // Refused without changing anything: no name, the same name twice, not a list, a made-up id.
  for (const folders of [[{ id: '@f1', name: ' ', items: [] }], [{ id: '@f1', name: 'A', items: [] }, { id: '@f3', name: 'a', items: [] }], 'Media', [{ id: '__proto__', name: 'A', items: [] }]]) {
    assert.equal((await put({ order: [], folders })).status, 400, JSON.stringify(folders));
  }
  assert.deepEqual((await c('GET', '/api/home')).json.bookmarkFolders, saved);

  assert.deepEqual((await put({ order: [], folders: [] })).json.folders, []);
  assert.equal('bookmarkFolders' in JSON.parse(fs.readFileSync(file, 'utf8')), false);

});

test('bookmark folders: the page and the extension put the same things in the same places', () => {
  const vm = require('node:vm');
  const { layout } = loadExtension({}, 'layout');
  const src = fs.readFileSync(path.join(root, 'public', 'js', 'bookmarks-ui.js'), 'utf8');
  const box = { state: { data: {} }, bmState: {} };
  vm.runInNewContext(`${src.slice(src.indexOf("const BM_HOME = "), src.indexOf('// Every app and link with its home-network'))}\nthis.go = bmLayout;`, box);
  const item = (id, group, dashboard) => ({ id, name: id[0].toUpperCase() + id.slice(1), group, hidden: false, home: `http://10.0.0.2/${id}/`, internet: '', ...(dashboard ? { name: 'Server Home', dashboard } : {}) });
  const items = [item('@home', '', true), item('plex', 'Apps'), item('sonarr', 'Apps'), item('unraid', 'Server'), item('abs', 'media')];
  const run = (order, folders, groups) => {
    box.state.data = { bookmarkOrder: order, bookmarkFolders: folders, groups: ['Server', 'Apps', 'media'] }; box.bmState.groups = groups;
    const page = (l) => l.map((x) => (x.items ? `${x.name}[${page(x.items)}]` : x.name)).join(',');
    const ext = (l) => l.map((x) => (x.children ? `${x.title}[${ext(x.children)}]` : x.title)).join(',');
    const a = page(box.go(items));
    assert.equal(ext(layout({ items, order, folders, groups: ['Server', 'Apps', 'media'] }, { which: 'home', groups, hidden: false })), a);
    return a;
  };
  const media = { id: '@f1', name: 'Media', items: ['sonarr', 'plex', 'gone'] }, none = { id: '@f2', name: 'Empty', items: [] };
  assert.equal(run([], [], false), 'Server Home,Abs,Plex,Sonarr,Unraid');
  assert.equal(run([], [media, none], false), 'Server Home,Media[Plex,Sonarr],Abs,Unraid');
  assert.equal(run(['unraid', '@home', '@f1', 'sonarr'], [media], false), 'Unraid,Server Home,Media[Sonarr,Plex],Abs');
  assert.equal(run(['unraid', '@home'], [media], false), 'Unraid,Server Home,Media[Plex,Sonarr],Abs');
  // With a sub-folder per group: a folder named like a group holds both, and an emptied group has no folder.
  assert.equal(run([], [media], true), 'Server Home,Media[Abs,Plex,Sonarr],Server[Unraid]');
  assert.equal(run([], [{ ...media, name: 'TV', items: ['sonarr'] }], true), 'Server Home,TV[Sonarr],Server[Unraid],Apps[Plex],media[Abs]');
});

test('bookmarks extension: folders you make in the browser are remembered, and what is yours is left alone', async () => {
  const { bookmarks: bm, show, find } = fakeBookmarks();
  const { layout, arrange, reconcile, wanted } = loadExtension(bm, 'layout, arrange, reconcile, wanted');
  const item = (id, name, group = 'Apps') => ({ id, name, group, hidden: false, home: `http://10.0.0.2/${id}/`, internet: `https://${id}.example.com/` });
  const data = { groups: ['Apps'], order: [], folders: [], items: [item('grafana', 'Grafana'), item('plex', 'Plex'), item('sonarr', 'Sonarr')] };
  const s = { which: 'home', groups: false, hidden: false };
  let was = null, st;
  const sync = async (d = data, o = s) => { st = { added: 0, updated: 0, moved: 0, removed: 0 }; was = JSON.parse(JSON.stringify(await arrange('1', layout(d, o), st, was))); return show(); };
  const without = (id) => ({ ...data, items: data.items.filter((i) => i.id !== id) });

  assert.equal(await sync(), 'Grafana,Plex,Sonarr');
  // A folder of your own, two apps dragged in, and a bookmark of yours beside them.
  const media = (await bm.create({ parentId: '1', index: 0, title: 'Media' })).id;
  await bm.move(find('Plex'), { parentId: media }); await bm.move(find('Sonarr'), { parentId: media });
  await bm.create({ parentId: media, title: 'IMDb', url: 'https://www.imdb.com/' });
  await bm.create({ parentId: '1', title: 'Later' }); // still empty, but yours
  const mine = 'Media[Plex,Sonarr,IMDb],Grafana,Later[]';
  assert.equal(await sync(), mine);
  assert.deepEqual(Object.values(st), [0, 0, 0, 0]);
  // Renamed and re-addressed apps change where they are; new ones go at the end.
  data.items[1] = { ...item('plex', 'Plex TV'), home: 'http://10.0.0.9/plex/' };
  data.items.push(item('radarr', 'Radarr'));
  assert.equal(await sync(), 'Media[Plex TV,Sonarr,IMDb],Grafana,Later[],Radarr');
  // An app that goes away for a while comes back to the folder you had it in.
  assert.equal(await sync(without('sonarr')), 'Media[Plex TV,IMDb],Grafana,Later[],Radarr');
  assert.equal(st.removed, 1);
  assert.equal(await sync(), 'Media[Plex TV,IMDb,Sonarr],Grafana,Later[],Radarr');
  // So does one you deleted by accident.
  await bm.remove(find('Plex TV'));
  assert.equal(await sync(), 'Media[IMDb,Sonarr,Plex TV],Grafana,Later[],Radarr');

  // Sub-folders per group turned on: what you placed stays, the rest moves into its group's folder...
  assert.equal(await sync(data, { ...s, groups: true }), 'Media[IMDb,Sonarr,Plex TV],Later[],Apps[Grafana,Radarr]');
  // ...follows the page when its group is renamed (the old folder goes)...
  data.items = data.items.map((i) => ({ ...i, group: 'Tools' }));
  assert.equal(await sync(data, { ...s, groups: true }), 'Media[IMDb,Sonarr,Plex TV],Later[],Tools[Grafana,Radarr]');
  // ...and a name you gave that folder yourself is kept.
  await bm.update(find('Tools'), { title: 'My tools' });
  assert.equal(await sync(data, { ...s, groups: true }), 'Media[IMDb,Sonarr,Plex TV],Later[],My tools[Grafana,Radarr]');
  // Home and internet addresses side by side.
  assert.equal(await sync(data, { ...s, which: 'both' }), 'Media[IMDb,Sonarr,Plex TV],Later[],Home network[Grafana,Radarr],Internet[Grafana,Plex TV,Radarr,Sonarr]');

  // A folder from the homepage arrives with its apps, and is renamed with it.
  const other = fakeBookmarks(), y = loadExtension(other.bookmarks, 'layout, arrange');
  const run = async (d, w) => JSON.parse(JSON.stringify(await y.arrange('1', y.layout(d, s), { added: 0, updated: 0, moved: 0, removed: 0 }, w)));
  let w = await run(data, null);
  w = await run({ ...data, folders: [{ id: '@f1', name: 'Media', items: ['plex', 'sonarr'] }] }, w);
  assert.equal(other.show(), 'Grafana,Radarr,Media[Plex TV,Sonarr]');
  w = await run({ ...data, folders: [{ id: '@f1', name: 'TV', items: ['plex', 'sonarr'] }] }, w);
  assert.equal(other.show(), 'Grafana,Radarr,TV[Plex TV,Sonarr]');
  await run(data, w); // the folder is deleted on the homepage
  assert.equal(other.show(), 'Grafana,Radarr,Plex TV,Sonarr');

  // Following the homepage instead: the folder is made to match it, yours included.
  await reconcile('1', wanted({ ...data, folders: [{ id: '@f1', name: 'Media', items: ['plex'] }], order: ['@f1'] }, s), st);
  assert.equal(show(), 'Media[Plex TV],Grafana,Radarr,Sonarr');
});

test('the README, changelog and template notes stay short, and the newest version is in both lists', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r/g, '');
  const { version } = JSON.parse(read('package.json'));
  const log = read('CHANGELOG.md');
  const notes = /<Changes>([\s\S]*?)<\/Changes>/.exec(read('unraid/unraid-home.xml'))[1];
  const heads = (t, re) => [...t.matchAll(re)].map((m) => [m[1], m[2]].sort().join(' '));
  const inLog = heads(log, /^## (\S+) — (\S+)$/gm), inNotes = heads(notes, /^### (\S+) — (\S+)$/gm);
  assert.ok(inLog[0].includes(version), 'CHANGELOG.md starts with this version');
  assert.deepEqual(inNotes, inLog.slice(0, 3), 'the template lists the newest three dates');
  const dates = [...log.matchAll(/^## \S+ — (\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(dates, [...new Set(dates)].sort().reverse(), 'one section per date, newest first');
  const tooLong = (t, max) => t.split('\n').filter((l) => l.length > max);
  assert.deepEqual(tooLong(log, 260), [], 'one short line per change');
  assert.deepEqual(tooLong(notes, 160), [], 'even shorter in the template');
  assert.ok(notes.length < 1800, 'template notes');
  assert.ok(read('README.md').length < 6500, 'README');
});

test('tailscale: the country filter lets your tailnet devices reach the login, and nobody pretending to be one', async () => {
  const url = 'http://127.0.0.1:18671';
  start('src/server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PORT: '18671', CONFIG_DIR: path.join(tmp, 'tailgeo'), GEO_ALLOW: 'US', PASSWORD: PW });
  await waitFor(`${url}/api/health`);
  const c = client(url);
  const serve = { 'X-Forwarded-For': '100.70.1.2', 'X-Forwarded-Proto': 'https' };
  assert.equal((await c('GET', '/login', undefined, serve)).status, 200);
  assert.equal((await c('GET', '/login', undefined, { 'X-Forwarded-For': 'fd7a:115c:a1e0::5' })).status, 200);
  assert.equal((await c('GET', '/api/home', undefined, serve)).status, 401, 'still has to sign in');
  assert.equal((await c('POST', '/api/login', { password: PW }, serve)).status, 200);
  const h = (await c('GET', '/api/home', undefined, serve)).json;
  assert.deepEqual([h.remote, h.readOnly], [true, true]);
  // The internet: no country, a tailnet address that isn't the last one, or one claimed through Cloudflare.
  for (const far of [{ 'X-Forwarded-For': '203.0.113.9' }, { 'X-Forwarded-For': '100.70.1.2, 203.0.113.9' }, { 'CF-Connecting-IP': '100.70.1.2', 'CF-IPCountry': 'RU' }, { ...serve, 'CF-Ray': 'x' }, { ...serve, 'CF-IPCountry': 'RU' }]) {
    assert.equal((await client(url)('GET', '/login', undefined, far)).status, 403, JSON.stringify(far));
  }
});
