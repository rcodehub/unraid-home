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
const totp = require('../totp');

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
  return async function call(method, url, body, headers = {}) {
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
}

test('start everything', async () => {
  start('dev/mock-docker.js', { MOCK_SOCK: SOCK });
  start('dev/mock-npm.js', { NPM_MOCK_PORT: '18605' });
  start('dev/mock-cloudflare.js', { CF_MOCK_PORT: '18606' });
  await sleep(500);
  const common = { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', HOST_IP: '192.168.5.105' };
  start('server.js', { ...common, PORT: String(ports.open), AUTH: 'off', CONFIG_DIR: path.join(tmp, 'open'), REMOTE_DOMAIN: 'example.com',
    NPM_URL: 'http://127.0.0.1:18605', NPM_USER: 'admin@example.com', NPM_PASSWORD: 'changeme',
    CLOUDFLARE_API_BASE: 'http://127.0.0.1:18606/client/v4', CLOUDFLARE_API_TOKEN: 'testtoken', CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_TUNNEL_ID: 't1' });
  start('server.js', { ...common, PORT: String(ports.auth), PASSWORD: PW, CONFIG_DIR: path.join(tmp, 'auth'), NOTIFY_WEBHOOK_URL: 'http://127.0.0.1:18607/hook' });
  await waitFor(`${base('open')}/api/health`);
  start('server.js', { ...common, PORT: String(ports.tfa), PASSWORD: PW, CONFIG_DIR: path.join(tmp, 'tfa') });
  await waitFor(`${base('auth')}/api/health`);
  await waitFor(`${base('tfa')}/api/health`);
});

test('containers are discovered and the page loads', async () => {
  const c = client(base('open'));
  const home = (await c('GET', '/api/home')).json;
  assert.ok(home.apps.length >= 3);
  assert.ok(home.apps.find((a) => a.id === 'plex'));
  const page = await c('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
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
  assert.equal(again.counts.new, 0);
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
  start('server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18632', CONFIG_DIR: path.join(tmp, 'noproxy'), TRUST_PROXY: 'false' });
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
  start('server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', PASSWORD: PW, PORT: '18633', CONFIG_DIR: path.join(tmp, 'v6'), LOGIN_MAX_ATTEMPTS: '3' });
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

test('settings file in /config fills in options (and wins over container variables)', async () => {
  const dir = path.join(tmp, 'filecfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server-home.env'), '# comment\nTITLE="From The File"\nexport SHOW_STATS=false\nPORT=1\nBOGUS=1\nREMOTE_DOMAIN=file.example # trailing\n');
  start('server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18630', CONFIG_DIR: dir, TITLE: 'From Env' });
  await waitFor('http://127.0.0.1:18630/api/health');
  const home = (await client('http://127.0.0.1:18630')('GET', '/api/home')).json;
  assert.equal(home.title, 'From The File');
  assert.equal(home.remoteDomainDefault, 'file.example');
  assert.ok(!fs.existsSync(path.join(dir, 'server-home.env.example')), 'no files are created');
});

test('container controls: off by default, work when enabled, never on unknown names', async () => {
  const off = client(base('open'));
  assert.equal((await off('POST', '/api/containers/sonarr/restart', {})).status, 403);
  start('server.js', { DOCKER_HOST: `unix://${SOCK}`, UPTIME_CHECKS: 'false', AUTH: 'off', PORT: '18631', CONFIG_DIR: path.join(tmp, 'ctl'), DOCKER_CONTROLS: 'true' });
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
  const sendMail = require('../smtp');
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
