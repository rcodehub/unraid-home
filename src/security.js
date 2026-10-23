'use strict';
/*
 * Security layer: login + signed sessions, brute-force limits, geo filtering, request limits,
 * Host/Origin checks and response headers. Dependency-free; used by server.js.
 *
 * Every request goes through gate() first. It either answers the request itself (blocked, login
 * required, rate limited ...) and returns null, or returns a context object for the route handlers:
 *   { ip, remote, secure, canEdit, authed, ... }
 *
 * "Remote" means the request did not come from your LAN: it arrived through a reverse proxy / Cloudflare
 * tunnel (proxy headers from a private address) or straight from a public address.
 */
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const net = require('net');
const path = require('path');
const totp = require('./totp');
const { qr } = require('./qr');

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const bool = (k, d) => /^(1|true|yes|on)$/i.test(env(k, String(d)));
const num = (k, d, min = 0) => { const n = Number(env(k, d)); return Number.isFinite(n) && n >= min ? n : d; };
const list = (v) => String(v || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

const MIN_PASSWORD = 12;
const PASSWORD_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
const SESSION_COOKIE = 'uh_session';

// Files and pages anyone may fetch without a session (the login page needs its own styles and scripts).
const PUBLIC_FILES = new Set(['/login', '/login.html', '/js/login.js', '/css/style.css', '/js/theme.js', '/favicon.svg', '/manifest.webmanifest', '/sw.js']);
const PUBLIC_API = new Set(['/api/health', '/api/login', '/api/session']);

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", // inline style: custom theme CSS
  "img-src 'self' https: http: data:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
].join('; ');

const isSet = (k) => process.env[k] !== undefined && process.env[k] !== '';

module.exports = function createSecurity({ configDir, readOnly, events, analytics, options }) {
  /*
   * Everything here is read through options.js when it is used, not captured at start, so a change on the
   * Settings page applies to the next request. The two exceptions are marked `restart` in the schema:
   * whether there is a login at all (AUTH) and the trusted networks list, which builds a lookup table once.
   *
   * SESSION_HOURS was the old single lifetime. If someone still has it set and has not set either of the
   * new timeouts, it decides both, so an existing container behaves as it did before.
   */
  const legacyMin = isSet('SESSION_HOURS') ? num('SESSION_HOURS', 24, 0.01) * 60 : null;
  const setOnPage = (k) => options && options.source(k) === 'page';
  const sessionMinutes = (k, fallback) => {
    if (setOnPage(k) || isSet(k) || legacyMin === null) return options ? options.num(k) : fallback;
    return legacyMin;
  };
  // Country and host lists are short, but they are read on every request, so cache the parsed Set and
  // rebuild it only when the text behind it changes.
  const setCache = new Map();
  const listSet = (k, fn) => {
    const raw = options ? options.str(k) : env(k, '');
    const hit = setCache.get(k);
    if (hit && hit.raw === raw) return hit.set;
    const built = new Set(list(raw).map(fn));
    setCache.set(k, { raw, set: built });
    return built;
  };
  const S = {
    authOn: options ? options.bool('AUTH') : !/^(0|false|off|no|none|disabled)$/i.test(env('AUTH', 'on')),
    lockedTryMs: 10e3, // a locked-out address may only try once per 10 s
    get trustProxy() { return options ? options.bool('TRUST_PROXY') : bool('TRUST_PROXY', true); },
    get requireLoginLan() { return options ? options.bool('REQUIRE_LOGIN_LAN') : bool('REQUIRE_LOGIN_LAN', false); },
    get lanMinutes() { return sessionMinutes('SESSION_TIMEOUT_LAN', 0); },
    get remoteMinutes() { return sessionMinutes('SESSION_TIMEOUT_REMOTE', 30); },
    get maxSessionMs() { return (options ? options.num('MAX_SESSION_DAYS') : num('MAX_SESSION_DAYS', 7, 0.1)) * 864e5; },
    get remoteReadOnly() { return options ? options.bool('REMOTE_READ_ONLY') : bool('REMOTE_READ_ONLY', true); },
    get maxFails() { return Math.max(1, Math.floor(options ? options.num('LOGIN_MAX_ATTEMPTS') : num('LOGIN_MAX_ATTEMPTS', 5, 1))); },
    get failWindowMs() { return (options ? options.num('LOGIN_WINDOW_MINUTES') : num('LOGIN_WINDOW_MINUTES', 15, 1)) * 60e3; },
    get lockMs() { return (options ? options.num('LOGIN_LOCKOUT_MINUTES') : num('LOGIN_LOCKOUT_MINUTES', 15, 1)) * 60e3; },
    get lockAllowsPassword() { return options ? options.bool('LOCKOUT_ALLOWS_PASSWORD') : bool('LOCKOUT_ALLOWS_PASSWORD', true); },
    get rateLimit() { return Math.floor(options ? options.num('RATE_LIMIT_PER_MIN') : num('RATE_LIMIT_PER_MIN', 600, 10)); },
    get geoAllow() { return listSet('GEO_ALLOW', (c) => c.toUpperCase()); },
    get geoBlock() { return listSet('GEO_BLOCK', (c) => c.toUpperCase()); },
    get allowedHosts() { return listSet('ALLOWED_HOSTS', (h) => h.toLowerCase()); },
  };
  const locked = () => (typeof readOnly === 'function' ? readOnly() : readOnly);
  // The activity log keeps the last few hundred events for the page; the analytics store keeps the long
  // history behind the dashboard. Activity-log entries that matter for history are mirrored into it.
  const TRACKED = {
    login_ok: 'login_ok', login_fail: 'login_fail', lockout: 'lockout', logout: 'logout',
    password_changed: 'password_changed', twofa_changed: 'twofa_changed',
  };
  const track = (kind, ci, extra = {}) => {
    if (analytics) analytics.record({ kind, ip: ci.ip, country: ci.country, remote: ci.remote, ...extra });
  };
  const note = (type, ci, detail, extra) => {
    if (events) events.add({ type, ip: ci.ip, country: ci.country, remote: ci.remote, detail });
    if (TRACKED[type]) track(TRACKED[type], ci, { detail, ...extra });
  };
  const log = (msg) => console.log(`[security] ${msg}`);
  const warn = (msg) => console.warn(`[security] WARNING: ${msg}`);

  /* ---------------------------------------------------------- addresses */

  const privateNets = new net.BlockList();
  for (const [a, p] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['169.254.0.0', 16], ['100.64.0.0', 10]]) privateNets.addSubnet(a, p, 'ipv4');
  privateNets.addSubnet('::1', 128, 'ipv6');
  privateNets.addSubnet('fc00::', 7, 'ipv6');
  privateNets.addSubnet('fe80::', 10, 'ipv6');

  const trustedNets = new net.BlockList();
  let trustedCount = 0;
  for (const entry of list(env('TRUSTED_NETS', ''))) {
    const [addr, bits] = entry.split('/');
    const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    const max = fam === 'ipv4' ? 32 : 128;
    if (!fam || (bits !== undefined && !(Number.isInteger(+bits) && +bits >= 0 && +bits <= max))) { warn(`ignoring bad TRUSTED_NETS entry "${entry}"`); continue; }
    if (bits === undefined) trustedNets.addAddress(addr, fam); else trustedNets.addSubnet(addr, +bits, fam);
    trustedCount++;
  }

  const normIp = (ip) => {
    ip = String(ip || '');
    return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
  };
  const inNets = (nets, ip) => {
    const fam = net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null;
    return fam ? nets.check(ip, fam) : false;
  };

  /*
   * Visitors on your VPN. Only the address the connection really comes from counts, never a proxy header:
   * a header saying "I am 100.101.102.103" can be typed by anyone the proxy lets in, so a request that came
   * through a proxy or tunnel is never a VPN visitor here, however it describes itself.
   */
  const tailscaleNets = new net.BlockList();
  tailscaleNets.addSubnet('100.64.0.0', 10, 'ipv4');
  tailscaleNets.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');
  let vpnCache = { raw: null, nets: null };
  const vpnNets = () => {
    const raw = options ? options.str('VPN_NETS') : env('VPN_NETS', '100.64.0.0/10,fd7a:115c:a1e0::/48,10.253.0.0/24');
    if (vpnCache.raw === raw) return vpnCache.nets;
    const nets = new net.BlockList();
    for (const entry of list(raw)) {
      const [addr, bits] = entry.split('/');
      const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
      const max = fam === 'ipv4' ? 32 : 128;
      if (!fam || (bits !== undefined && !(Number.isInteger(+bits) && +bits >= 0 && +bits <= max))) { warn(`ignoring bad VPN_NETS entry "${entry}"`); continue; } // eslint-disable-line no-continue
      if (bits === undefined) nets.addAddress(addr, fam); else nets.addSubnet(addr, +bits, fam);
    }
    vpnCache = { raw, nets };
    return nets;
  };
  const vpnHome = () => (options ? options.bool('VPN_AS_HOME') : bool('VPN_AS_HOME', true));
  // 'tailscale', 'wireguard' or '' for an address. Only private addresses can be VPN addresses.
  function vpnKind(ip) {
    if (!inNets(privateNets, ip) || !inNets(vpnNets(), ip)) return '';
    return inNets(tailscaleNets, ip) ? 'tailscale' : 'wireguard';
  }

  // What we know about who is asking. Proxy headers are believed only when they come from a private address
  // (your tunnel / reverse proxy); a request straight from the internet can't claim to be anyone else.
  function client(req) {
    if (req._ci) return req._ci;
    const peer = normIp(req.socket.remoteAddress);
    const vpnPeer = vpnKind(peer);
    // VPN_AS_HOME off: a VPN address is treated like an internet one, headers and all.
    const peerPrivate = inNets(privateNets, peer) && !(vpnPeer && !vpnHome());
    const h = req.headers;
    const trusted = S.trustProxy && peerPrivate;
    let ip = peer, viaProxy = false, country = '', secure = !!req.socket.encrypted;
    // Proxy headers mean the request came through a tunnel / reverse proxy even when we don't trust their
    // contents, so TRUST_PROXY=false must not turn internet traffic into "LAN" traffic. We fail closed:
    // the request counts as remote, but the address and country stay unknown (so GEO_ALLOW will refuse it).
    if (!trusted && (h['cf-connecting-ip'] || h['cf-ray'] || h['x-forwarded-for'] || h['x-forwarded-proto'] || h['x-real-ip'])) viaProxy = true;
    if (trusted) {
      const cf = normIp((h['cf-connecting-ip'] || '').trim());
      const xff = String(h['x-forwarded-for'] || '').split(',').map((s) => normIp(s.trim())).filter(Boolean).pop();
      const real = cf || xff || normIp((h['x-real-ip'] || '').trim());
      if (real && net.isIP(real)) { ip = real; viaProxy = true; }
      else if (h['cf-ray'] || h['x-forwarded-for'] || h['x-forwarded-proto']) viaProxy = true;
      const cc = String(h['cf-ipcountry'] || '').toUpperCase();
      country = /^[A-Z0-9]{2}$/.test(cc) ? cc : '';
      secure = secure || /^https$/i.test(String(h['x-forwarded-proto'] || '').split(',')[0].trim()) || /"scheme":"https"/.test(h['cf-visitor'] || '');
    }
    const remote = viaProxy || !peerPrivate;
    const vpn = viaProxy ? '' : vpnPeer;
    return (req._ci = { peer, peerPrivate, ip, viaProxy, remote, vpn, country: country || 'XX', secure });
  }

  /* ---------------------------------------------------------- rate limits */

  const geoSeen = new Map(); // ip|country -> last time we logged it
  const hits = new Map();   // ip -> { n, reset }
  const fails = new Map();  // ip -> { times: [], lockUntil, strikes }
  const globalFails = [];
  let lastLoginAt = 0;
  const prune = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    for (const [k, v] of fails) {
      v.times = v.times.filter((t) => now - t < S.failWindowMs);
      if (!v.times.length && v.lockUntil < now && now - (v.last || 0) > 24 * 3600e3) fails.delete(k);
    }
    while (globalFails.length && now - globalFails[0] > 10 * 60e3) globalFails.shift();
  }, 60e3);
  prune.unref();

  // Both tables are capped so a flood of addresses can't eat memory. Make room by dropping entries instead
  // of refusing new ones: an entry that is never stored is an entry that is never rate limited or locked out.
  function makeRoom(map, limit, inUse) {
    if (map.size < limit) return;
    let freed = 0;
    for (const [k, v] of map) {           // Maps iterate oldest first
      if (inUse && inUse(v)) continue;
      map.delete(k);
      if (++freed >= 256) break;
    }
    while (map.size >= limit) map.delete(map.keys().next().value); // everything is in use: drop the oldest
  }

  function overRate(ip) {
    const now = Date.now();
    let h = hits.get(ip);
    if (!h || h.reset < now) { h = { n: 0, reset: now + 60e3 }; makeRoom(hits, 50000, (v) => v.reset > now); hits.set(ip, h); }
    return ++h.n > S.rateLimit;
  }

  // One address at a time for IPv4; for IPv6 the whole /64, because a single visitor is usually handed one
  // and an attacker with a /64 could otherwise use a fresh address for every guess.
  function failKey(ip) {
    if (!net.isIPv6(ip)) return ip;
    const full = ip.includes('::') ? (() => {
      const [a, b] = ip.split('::');
      const l = a ? a.split(':') : [], r = b ? b.split(':') : [];
      return [...l, ...Array(Math.max(0, 8 - l.length - r.length)).fill('0'), ...r];
    })() : ip.split(':');
    return full.length >= 4 ? `${full.slice(0, 4).map((g) => (g || '0').toLowerCase()).join(':')}::/64` : ip;
  }

  const lockedFor = (ip) => { const f = fails.get(failKey(ip)); return f && f.lockUntil > Date.now() ? f.lockUntil - Date.now() : 0; };
  const failEntry = (ip) => fails.get(failKey(ip));
  const clearFails = (ip) => fails.delete(failKey(ip));

  function recordFail(rawIp) {
    const now = Date.now();
    const ip = failKey(rawIp);
    let f = fails.get(ip);
    if (!f) { f = { times: [], lockUntil: 0, strikes: 0 }; makeRoom(fails, 20000, (v) => v.lockUntil > now || v.times.length); fails.set(ip, f); }
    f.last = now;
    f.times = f.times.filter((t) => now - t < S.failWindowMs);
    f.times.push(now);
    globalFails.push(now);
    if (f.times.length >= S.maxFails) {
      f.strikes++;
      f.lockUntil = now + Math.min(S.lockMs * 2 ** (f.strikes - 1), 24 * 3600e3); // doubles each time, max a day
      f.times = [];
      log(`login locked for ${ip} (${Math.round((f.lockUntil - now) / 60e3)} min) after repeated failures`);
      return Math.round((f.lockUntil - now) / 60e3);
    }
    return 0;
  }

  /* ---------------------------------------------------------- passwords */

  const authFile = path.join(configDir, 'auth.json');
  const keyFile = path.join(configDir, 'session.key');
  let pw = null;          // { salt, hash, source }
  let secret = null;
  let pwTag = '';
  let scryptBusy = 0;

  const scrypt = (password, salt) => new Promise((resolve, reject) => {
    crypto.scrypt(password.normalize('NFKC'), salt, 32, SCRYPT, (e, k) => (e ? reject(e) : resolve(k)));
  });

  async function writePrivate(file, data) {
    await fsp.mkdir(configDir, { recursive: true });
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, data, { mode: 0o600 });
    await fsp.rename(tmp, file);
    try { await fsp.chmod(file, 0o600); } catch { /* best effort (e.g. some network shares) */ }
  }

  function newPassword() {
    const pick = () => PASSWORD_ALPHABET[crypto.randomInt(PASSWORD_ALPHABET.length)];
    return Array.from({ length: 4 }, () => Array.from({ length: 5 }, pick).join('')).join('-');
  }

  async function makePw(password, source) {
    const salt = crypto.randomBytes(16);
    return { salt, hash: await scrypt(password, salt), source };
  }

  async function savePw() {
    await writePrivate(authFile, JSON.stringify({
      version: 1, kdf: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
      salt: pw.salt.toString('base64'), hash: pw.hash.toString('base64'), source: pw.source, updated: new Date().toISOString(),
    }, null, 2));
  }

  async function init() {
    if (!S.trustProxy) warn('TRUST_PROXY is off: proxy headers are ignored, so tunnel traffic is treated as remote with an unknown country. GEO_ALLOW will refuse it and lockouts count per proxy, not per visitor.');
    if (!S.authOn) { warn('AUTH is off: anyone who can reach this page can see and change everything.'); return; }
    try { secret = Buffer.from((await fsp.readFile(keyFile, 'utf8')).trim(), 'base64'); } catch { secret = null; }
    if (!secret || secret.length < 32) {
      secret = crypto.randomBytes(48);
      await writePrivate(keyFile, secret.toString('base64'));
    }
    if (process.env.PASSWORD) {
      if (process.env.PASSWORD.length < MIN_PASSWORD) warn(`PASSWORD is shorter than ${MIN_PASSWORD} characters. Use a longer one.`);
      pw = await makePw(process.env.PASSWORD, 'env');
      log('login password comes from the PASSWORD variable (it can\'t be changed from the page)');
    } else {
      let loaded = null;
      try {
        const j = JSON.parse(await fsp.readFile(authFile, 'utf8'));
        const salt = Buffer.from(j.salt, 'base64'), hash = Buffer.from(j.hash, 'base64');
        if (j.kdf === 'scrypt' && j.N === SCRYPT.N && j.r === SCRYPT.r && j.p === SCRYPT.p && salt.length >= 16 && hash.length === 32) {
          loaded = { salt, hash, source: j.source || 'user' };
        }
      } catch (e) {
        if (e.code !== 'ENOENT') warn(`could not read ${authFile} (${e.message})`);
      }
      if (loaded) pw = loaded;
      else {
        try { await fsp.rename(authFile, `${authFile}.bad`); } catch { /* none to move */ }
        const first = newPassword();
        pw = await makePw(first, 'generated');
        await savePw();
        const bar = '='.repeat(62);
        console.log(`\n${bar}\n  FIRST START: your login password is\n\n      ${first}\n\n  Write it down now. It is stored only as a salted hash in\n  ${authFile}\n  and is not shown again. Set the PASSWORD variable or use\n  "Change password" on the page to pick your own. To get a new\n  generated password, delete that file and restart the container.\n${bar}\n`);
      }
    }
    pwTag = crypto.createHash('sha256').update(pw.hash).digest('hex').slice(0, 12);
    await loadTf();
  }

  async function verify(password) {
    if (typeof password !== 'string' || !password || password.length > 1024) return false;
    const h = await scrypt(password, pw.salt);
    return crypto.timingSafeEqual(h, pw.hash);
  }

  /* ---------------------------------------------------------- two-factor (TOTP) */

  // /config/totp.json holds the authenticator secret encrypted (AES-256-GCM, key derived from session.key)
  // and hashed one-time recovery codes. While it exists, signing in needs the password AND a code.
  const totpFile = path.join(configDir, 'totp.json');
  const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
  let tf = null;        // { secret: Buffer|null, enc: {iv,tag,data}, recovery: [sha256], last: step, since: ms }
  let pending = null;   // { secret, exp, tries } while someone is setting it up

  const tfKey = () => Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(0), 'unraid-home totp v1', 32));
  const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
  const normRecovery = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const prettyRecovery = (c) => `${c.slice(0, 5)}-${c.slice(5)}`;

  function encryptSecret(sec) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', tfKey(), iv);
    const data = Buffer.concat([c.update(sec), c.final()]);
    return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  const saveTf = () => writePrivate(totpFile, JSON.stringify({
    version: 1, ...tf.enc, recovery: tf.recovery, last: tf.last, enabled: new Date(tf.since).toISOString(),
  }, null, 2));

  async function loadTf() {
    let j;
    try { j = JSON.parse(await fsp.readFile(totpFile, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') warn(`could not read ${totpFile} (${e.message}); two-factor is NOT being enforced until that is fixed`);
      return;
    }
    let sec = null;
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', tfKey(), Buffer.from(j.iv, 'base64'));
      d.setAuthTag(Buffer.from(j.tag, 'base64'));
      sec = Buffer.concat([d.update(Buffer.from(j.data, 'base64')), d.final()]);
    } catch {
      warn('totp.json cannot be decrypted (was session.key changed or deleted?). Two-factor is still required: sign in with a recovery code, or delete /config/totp.json to turn it off.');
    }
    tf = {
      secret: sec, enc: { iv: j.iv, tag: j.tag, data: j.data },
      recovery: Array.isArray(j.recovery) ? j.recovery.filter((x) => /^[0-9a-f]{64}$/.test(x)) : [],
      last: Number(j.last) || 0, since: Date.parse(j.enabled) || Date.now(),
    };
    log(`two-factor login is on (${tf.recovery.length} recovery codes left)`);
  }

  function makeRecoveryCodes() {
    const plain = Array.from({ length: 8 }, () => Array.from({ length: 10 }, () => RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)]).join(''));
    return { shown: plain.map(prettyRecovery), hashes: plain.map((c) => sha(`recovery:${c}`)) };
  }

  // Accepts a 6-digit authenticator code or a recovery code. Returns 'totp' | 'recovery' | ''.
  async function checkSecond(code) {
    if (!tf) return '';
    const c = String(code || '').trim();
    if (c.length > 40) return '';
    if (/^\d{3}\s?\d{3}$/.test(c)) {
      if (!tf.secret) return '';
      const step = totp.verify(tf.secret, c);
      if (step < 0 || step <= tf.last) return ''; // wrong, or this code (or an older one) was already used
      tf.last = step;
      saveTf().catch((e) => warn(`could not save totp.json (${e.message})`));
      return 'totp';
    }
    const rc = normRecovery(c);
    if (rc.length !== 10) return '';
    const h = Buffer.from(sha(`recovery:${rc}`));
    const i = tf.recovery.findIndex((x) => crypto.timingSafeEqual(Buffer.from(x), h));
    if (i < 0) return '';
    tf.recovery.splice(i, 1);
    saveTf().catch((e) => warn(`could not save totp.json (${e.message})`));
    return 'recovery';
  }

  /* ---------------------------------------------------------- sessions */

  const b64u = (b) => Buffer.from(b).toString('base64url');
  const mac = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');

  /*
   * Session lifetime. The two timeouts (home network and internet) are idle timeouts: they count from the
   * last time the session was used, not from when you signed in, so an open tab you keep using never logs
   * you out. Which one applies is decided per request, by where the request is coming from right now --
   * so a session started at home does not become an unlimited session for someone who takes the cookie and
   * uses it from the internet.
   *
   * The cookie itself is kept for as long as the most generous of the two allows; the server, not the
   * browser, decides whether a session is still good.
   */
  const limits = () => ({ lanMs: S.lanMinutes * 60e3, remoteMs: S.remoteMinutes * 60e3, requireLoginLan: S.requireLoginLan });
  const idleMsFor = (ci) => { const l = limits(); return ci.remote ? l.remoteMs : l.lanMs; };

  function issue(iat) {
    const now = Date.now();
    const start = iat || now;
    const l = limits();
    const longest = (l.lanMs === 0 || l.remoteMs === 0) ? 400 * 864e5 : Math.min(S.maxSessionMs, Math.max(l.lanMs, l.remoteMs));
    const body = b64u(JSON.stringify({ iat: start, rf: now, t: pwTag }));
    return { token: `${body}.${mac(body)}`, maxAge: Math.max(0, Math.floor(longest / 1000)) };
  }

  function cookieFrom(req) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) return part.slice(i + 1).trim();
    }
    return '';
  }

  function readSession(req, ci) {
    if (!secret || !pw) return null;
    const tok = cookieFrom(req);
    const dot = tok.indexOf('.');
    if (dot < 1 || tok.length > 600) return null;
    const body = tok.slice(0, dot), sig = tok.slice(dot + 1);
    const want = mac(body);
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    let s;
    try { s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
    if (!s || s.t !== pwTag) return null;
    const now = Date.now();
    const rf = Number(s.rf) || Number(s.iat) || 0;
    const idle = idleMsFor(ci);
    if (idle > 0) {
      if (!(rf + idle > now)) return null;                       // idle for too long
      if (!(Number(s.iat) + S.maxSessionMs > now)) return null;  // and never beyond the absolute cap
    } else if (s.exp && !(s.exp > now)) return null;             // a cookie from an older version
    return s;
  }

  function setCookie(res, ci, value, maxAge) {
    const attrs = [`${SESSION_COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
    if (ci.secure) attrs.push('Secure');
    res.setHeader('Set-Cookie', attrs.join('; '));
  }

  /* ---------------------------------------------------------- headers + gate */

  function baseHeaders(res, ci) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (ci.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }

  function plain(res, code, text, extra) {
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    res.end(text);
  }

  const geoAllowed = (ci) => {
    if (!ci.remote) return true; // the LAN is never geo-filtered
    if (S.geoAllow.size) return S.geoAllow.has(ci.country);
    return !S.geoBlock.has(ci.country);
  };

  function gate(req, res, rawPath) {
    const ci = client(req);
    baseHeaders(res, ci);

    // Host header: stops DNS-rebinding style tricks when a list of expected names is configured.
    if (S.allowedHosts.size && rawPath !== '/api/health') {
      const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
      if (!S.allowedHosts.has(host)) {
        log(`rejected Host "${host.slice(0, 80)}" from ${ci.ip}`);
        track('blocked_host', ci, { detail: `Host ${host.slice(0, 80)}`, path: rawPath });
        plain(res, 421, 'Misdirected request'); return null;
      }
    }
    // /api/health stays readable from anywhere (monitoring, the container's own health check) but is still
    // counted against the per-address request limit, so it can't be used as an unmetered endpoint.
    if (rawPath !== '/api/health') {
      if (!geoAllowed(ci)) {
        log(`blocked ${ci.ip} (${ci.country}) by geo filter`);
        const k = `${ci.ip}|${ci.country}`, nowMs = Date.now();
        if (nowMs - (geoSeen.get(k) || 0) > 10 * 60e3) { geoSeen.set(k, nowMs); if (geoSeen.size > 5000) geoSeen.clear(); note('geo_blocked', ci, `Country ${ci.country} is not allowed`); }
        // The activity log only keeps one of these per address every 10 minutes; the history keeps them all.
        track('blocked_geo', ci, { detail: `Country ${ci.country} is not allowed`, path: rawPath });
        plain(res, 403, 'Forbidden'); return null;
      }
    }
    if (overRate(ci.ip)) {
      track('blocked_rate', ci, { detail: `Over ${S.rateLimit} requests a minute`, path: rawPath });
      plain(res, 429, 'Too many requests', { 'Retry-After': '60' }); return null;
    }

    const write = !['GET', 'HEAD'].includes(req.method);
    if (write) {
      // Browsers always say where a request came from. Anything from another site is refused.
      const origin = req.headers.origin;
      if (origin && origin !== 'null') {
        let oh = '';
        try { oh = new URL(origin).host.toLowerCase(); } catch { /* bad origin */ }
        const hosts = [req.headers.host, ...(ci.peerPrivate ? [req.headers['x-forwarded-host']] : [])].filter(Boolean).map((h) => String(h).split(',')[0].trim().toLowerCase());
        if (!oh || !hosts.includes(oh)) {
          log(`blocked cross-origin ${req.method} ${rawPath} from ${ci.ip}`);
          track('blocked_origin', ci, { detail: `From ${String(origin).slice(0, 80)}`, path: rawPath });
          plain(res, 403, 'Cross-origin request blocked'); return null;
        }
      } else if (origin === 'null' || /^cross-site$/i.test(req.headers['sec-fetch-site'] || '')) {
        track('blocked_origin', ci, { detail: 'Marked cross-site by the browser', path: rawPath });
        plain(res, 403, 'Cross-origin request blocked'); return null;
      }
    }

    const ctx = { ip: ci.ip, remote: ci.remote, secure: ci.secure, authed: false, bypass: false, session: null, ci };
    /*
     * Who may change things. Two separate questions:
     *   - the internet is read-only unless you turn that off (REMOTE_READ_ONLY)
     *   - the lock (READ_ONLY) means "signing in is required before anything can be changed"
     *
     * The lock deliberately does NOT apply to someone signed in with the password. A setting that can
     * switch itself off and leave no way back in is a trap: the lock lives in options.json, which wins
     * over the container variable, so without this you could not undo it from the template either.
     * Signing in is the key, and the lock does nothing at all when there is no login to sign in with.
     */
    const lockOn = () => S.authOn && locked();
    const setEdit = () => { ctx.canEdit = !(ci.remote && S.remoteReadOnly) && (!lockOn() || (ctx.authed && !ctx.bypass)); };
    ctx.locked = lockOn();
    setEdit();

    const isPublic = PUBLIC_FILES.has(rawPath) || PUBLIC_API.has(rawPath) || (rawPath.startsWith('/pwa/') && /^\/pwa\/[\w.-]+\.png$/.test(rawPath));
    if (!S.authOn) { ctx.authed = true; ctx.bypass = true; setEdit(); return ctx; }

    // A real sign-in is checked first, so signing in deliberately always beats a bypass: that is what lets
    // you change the password, set up an authenticator, or take the lock off again.
    const sess = readSession(req, ci);
    if (sess) {
      ctx.authed = true;
      ctx.session = sess;
      setEdit();
      // Keep the idle window sliding. Re-issue well before the timeout runs out, and at least hourly.
      const idle = idleMsFor(ci);
      const every = idle > 0 ? Math.max(60e3, Math.floor(idle / 4)) : 3600e3;
      if (Date.now() - sess.rf > every) { const t = issue(sess.iat); setCookie(res, ci, t.token, t.maxAge); }
      return ctx;
    }

    // Not signed in: your home network may be allowed through anyway (to look, not to change, when locked).
    if (!ci.remote && !limits().requireLoginLan) { ctx.authed = true; ctx.bypass = true; setEdit(); return ctx; }
    if (!ci.remote && trustedCount && inNets(trustedNets, ci.peer)) { ctx.authed = true; ctx.bypass = true; setEdit(); return ctx; }
    if (isPublic) return ctx;

    if (rawPath.startsWith('/api/')) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Login required', login: true }));
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      // Relative, so the page still works behind a proxy under a sub-path, but climbing out of any folder
      // first: from /js/app.js a bare "login" would mean /js/login, which redirects again, forever.
      const up = '../'.repeat(Math.max(0, rawPath.split('/').length - 2));
      res.writeHead(302, { Location: `${up}login`, 'Cache-Control': 'no-store' });
      res.end();
    } else plain(res, 401, 'Login required');
    return null;
  }

  /* ---------------------------------------------------------- auth API */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const failSeen = new Map(); // ip -> last time a failed sign-in was written to the history

  // Count a failure; if that tipped the address into a lockout, record it.
  function failed(ctx) {
    const mins = recordFail(ctx.ip);
    if (mins) note('lockout', ctx.ci, `Locked out for ${mins} minute${mins === 1 ? '' : 's'} after repeated wrong passwords`);
    return mins;
  }

  function mustManage(ctx, HttpError) {
    if (!S.authOn) throw new HttpError(400, 'Login is turned off');
    if (!ctx.canEdit) throw new HttpError(403, 'Change this from your home network');
    if (!ctx.authed || ctx.bypass) throw new HttpError(403, 'Log in with the password first');
  }

  // Password + a code (or recovery code), checked together, for sensitive 2FA changes.
  async function reauth(ctx, b, HttpError) {
    if (lockedFor(ctx.ip)) throw new HttpError(429, 'Too many wrong attempts. Try again later.');
    if (scryptBusy >= 3) throw new HttpError(429, 'Busy. Try again in a few seconds.');
    scryptBusy++;
    let ok = false;
    try { ok = await verify(b.password); } finally { scryptBusy--; }
    if (!ok) { failed(ctx); await sleep(300); throw new HttpError(401, 'Wrong password'); }
    const second = await checkSecond(b.code);
    if (!second) { failed(ctx); await sleep(300); throw new HttpError(401, 'Wrong code'); }
    return second;
  }

  // Returns true if it handled the request.
  async function handleAuthApi(req, res, rawPath, ctx, { send, readJson, HttpError }) {
    if (rawPath === '/api/session' && req.method === 'GET') {
      send(res, 200, { auth: S.authOn, authed: ctx.authed, bypass: ctx.bypass, totp: !!tf });
      return true;
    }
    if (rawPath === '/api/logout' && req.method === 'POST') {
      setCookie(res, ctx.ci, '', 0);
      if (ctx.authed && !ctx.bypass) note('logout', ctx.ci, '');
      send(res, 200, { ok: true });
      return true;
    }
    if (rawPath === '/api/login' && req.method === 'POST') {
      if (!S.authOn) throw new HttpError(400, 'Login is turned off');
      const ip = ctx.ip;
      const wait = lockedFor(ip);
      const now = Date.now();
      if (wait) {
        const f = failEntry(ip);
        const since = now - (f.lastTry || 0);
        if (!S.lockAllowsPassword) {
          res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
          throw new HttpError(429, `Too many wrong passwords. Try again in ${Math.ceil(wait / 60e3)} minute${wait > 60e3 ? 's' : ''}.`);
        }
        if (since < S.lockedTryMs) {
          const sec = Math.ceil((S.lockedTryMs - since) / 1000);
          res.setHeader('Retry-After', String(sec));
          throw new HttpError(429, `Locked out after too many wrong passwords. You can try again in ${sec} second${sec === 1 ? '' : 's'}.`);
        }
        f.lastTry = now;
      }
      while (globalFails.length && now - globalFails[0] > 10 * 60e3) globalFails.shift();
      // Under a spread-out attack (many addresses), slow everyone down to one attempt every couple of seconds.
      if (globalFails.length >= S.maxFails * 8 && now - lastLoginAt < 2000) throw new HttpError(429, 'Busy. Try again in a few seconds.');
      if (scryptBusy >= 3) throw new HttpError(429, 'Busy. Try again in a few seconds.');
      lastLoginAt = now;
      const body = await readJson(req);
      // Either the password on its own, or (once two-factor is on) an authenticator / recovery code on its own.
      const hasPw = typeof body.password === 'string' && body.password.length > 0;
      const hasCode = tf && typeof body.code === 'string' && body.code.trim().length > 0;
      if (!hasPw && !hasCode) throw new HttpError(400, tf ? 'Enter your password or a code' : 'Enter your password');
      let ok = false;
      let second = 'n/a';
      if (hasPw) {
        scryptBusy++;
        try { ok = await verify(body.password); } finally { scryptBusy--; }
      } else {
        // A code is much easier to guess than a password, so it gets no lockout bypass.
        if (wait) {
          res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
          throw new HttpError(429, `Too many wrong attempts. Try again in ${Math.ceil(wait / 60e3)} minute${wait > 60e3 ? 's' : ''}.`);
        }
        second = await checkSecond(body.code);
        ok = !!second;
      }
      if (!ok) {
        const what = hasPw ? 'password' : 'code';
        if (wait) globalFails.push(Date.now()); // already locked: count it, but don't extend the lockout
        else failed(ctx);
        log(`failed login from ${ip}${ctx.ci.remote ? ` (${ctx.ci.country})` : ''}${wait ? ' while locked out' : ''}`);
        if (now - (failSeen.get(ip) || 0) > 30e3) { failSeen.set(ip, now); if (failSeen.size > 5000) failSeen.clear(); note('login_fail', ctx.ci, `Wrong ${what}${wait ? ' (while locked out)' : ''}`); }
        await sleep(250 + crypto.randomInt(250));
        throw new HttpError(401, wait ? `Wrong ${what}. This address is still locked out; only the correct password gets in.` : `Wrong ${what}`);
      }
      if (wait) log(`${ip} signed in with the correct credentials during a lockout; lockout cleared`);
      clearFails(ip);
      const t = issue();
      setCookie(res, ctx.ci, t.token, t.maxAge);
      log(`login from ${ip}${ctx.ci.remote ? ` (${ctx.ci.country})` : ''}`);
      let isNewCountry = false;
      if (events && ctx.ci.remote) {
        const prior = events.all().filter((e) => e.type === 'login_ok' && e.remote);
        isNewCountry = prior.length > 0 && !prior.some((e) => e.country === ctx.ci.country);
      }
      // Which way they got in: useful to see at a glance whether recovery codes are being leaned on.
      const method = second === 'recovery' ? 'recovery' : second === 'totp' ? 'authenticator' : 'password';
      note('login_ok', ctx.ci, second === 'recovery' ? 'Signed in with a recovery code' : (wait ? 'Signed in during a lockout' : ''), { method });
      if (isNewCountry) note('login_new_country', ctx.ci, `First sign-in from ${ctx.ci.country}`);
      if (second === 'recovery') note('recovery_used', ctx.ci, `${tf.recovery.length} recovery code${tf.recovery.length === 1 ? '' : 's'} left`);
      send(res, 200, { ok: true });
      return true;
    }
    if (rawPath === '/api/password' && req.method === 'POST') {
      if (!S.authOn) throw new HttpError(400, 'Login is turned off');
      if (!ctx.canEdit) throw new HttpError(403, 'Change the password from your home network');
      if (pw.source === 'env') throw new HttpError(400, 'The password is set by the PASSWORD variable. Change it there.');
      if (!ctx.authed || ctx.bypass) throw new HttpError(403, 'Log in with the password to change it');
      const b = await readJson(req);
      const wait = lockedFor(ctx.ip);
      if (wait) throw new HttpError(429, 'Too many wrong passwords. Try again later.');
      if (scryptBusy >= 3) throw new HttpError(429, 'Busy. Try again in a few seconds.');
      scryptBusy++;
      let ok = false;
      try { ok = await verify(b.current); } finally { scryptBusy--; }
      if (!ok) { failed(ctx); await sleep(300); throw new HttpError(401, 'Current password is wrong'); }
      if (typeof b.next !== 'string' || b.next.length < MIN_PASSWORD) throw new HttpError(400, `The new password needs at least ${MIN_PASSWORD} characters`);
      if (b.next.length > 200) throw new HttpError(400, 'That password is too long (200 characters max)');
      pw = await makePw(b.next, 'user');
      await savePw();
      pwTag = crypto.createHash('sha256').update(pw.hash).digest('hex').slice(0, 12); // signs everyone else out
      const t = issue();
      setCookie(res, ctx.ci, t.token, t.maxAge);
      log(`password changed from ${ctx.ip}`);
      note('password_changed', ctx.ci, '');
      send(res, 200, { ok: true });
      return true;
    }

    /* ---- two-factor management (home network only, signed in with the password) ---- */
    if (rawPath === '/api/2fa/setup' && req.method === 'POST') {
      mustManage(ctx, HttpError);
      if (tf) throw new HttpError(400, 'Two-factor login is already on');
      pending = { secret: totp.newSecret(), exp: Date.now() + 10 * 60e3, tries: 0 };
      const link = totp.uri(pending.secret, 'admin', 'Server Home');
      send(res, 200, { secret: totp.b32encode(pending.secret).match(/.{1,4}/g).join(' '), uri: link, qr: qr(link) });
      return true;
    }
    if (rawPath === '/api/2fa/enable' && req.method === 'POST') {
      mustManage(ctx, HttpError);
      if (tf) throw new HttpError(400, 'Two-factor login is already on');
      const b = await readJson(req);
      if (!pending || pending.exp < Date.now()) { pending = null; throw new HttpError(400, 'That setup expired. Start again.'); }
      if (++pending.tries > 10) { pending = null; throw new HttpError(429, 'Too many wrong codes. Start again.'); }
      const step = totp.verify(pending.secret, b.code);
      if (step < 0) throw new HttpError(400, 'That code does not match. Check the time on your phone and try the next code.');
      const codes = makeRecoveryCodes();
      tf = { secret: pending.secret, enc: encryptSecret(pending.secret), recovery: codes.hashes, last: step, since: Date.now() };
      pending = null;
      await saveTf();
      log(`two-factor login turned on from ${ctx.ip}`);
      note('twofa_changed', ctx.ci, 'Two-factor login turned on');
      send(res, 200, { ok: true, recovery: codes.shown });
      return true;
    }
    if (rawPath === '/api/2fa/disable' && req.method === 'POST') {
      mustManage(ctx, HttpError);
      if (!tf) throw new HttpError(400, 'Two-factor login is not on');
      await reauth(ctx, await readJson(req), HttpError);
      tf = null;
      try { await fsp.unlink(totpFile); } catch { /* already gone */ }
      log(`two-factor login turned off from ${ctx.ip}`);
      note('twofa_changed', ctx.ci, 'Two-factor login turned off');
      send(res, 200, { ok: true });
      return true;
    }
    if (rawPath === '/api/2fa/recovery' && req.method === 'POST') {
      mustManage(ctx, HttpError);
      if (!tf) throw new HttpError(400, 'Two-factor login is not on');
      await reauth(ctx, await readJson(req), HttpError);
      const codes = makeRecoveryCodes();
      tf.recovery = codes.hashes;
      await saveTf();
      note('twofa_changed', ctx.ci, 'New recovery codes made');
      send(res, 200, { ok: true, recovery: codes.shown });
      return true;
    }
    return false;
  }

  const status = (ctx) => {
    const l = limits();
    return {
      enabled: S.authOn && !ctx.bypass,
      loginOn: S.authOn,                 // a login exists, even if this visitor was let through without it
      signedIn: ctx.authed && !ctx.bypass,
      canChangePassword: S.authOn && !ctx.bypass && pw && pw.source !== 'env' && ctx.canEdit,
      totp: { on: !!tf, canManage: S.authOn && !ctx.bypass && ctx.canEdit, recoveryLeft: tf ? tf.recovery.length : 0 },
      session: {
        requireLoginLan: l.requireLoginLan,
        lanMinutes: Math.round(l.lanMs / 60e3),
        remoteMinutes: Math.round(l.remoteMs / 60e3),
        maxDays: Math.round(S.maxSessionMs / 864e5),
        canChange: S.authOn && ctx.canEdit,
      },
    };
  };

  const summary = () => ({
    auth: S.authOn, twofa: !!tf, geoAllow: [...S.geoAllow], geoBlock: [...S.geoBlock], trustedNets: trustedCount,
    remoteReadOnly: S.remoteReadOnly, allowedHosts: S.allowedHosts.size, trustProxy: S.trustProxy,
    requireLoginLan: limits().requireLoginLan,
    sessionMinutes: { lan: Math.round(limits().lanMs / 60e3), remote: Math.round(limits().remoteMs / 60e3) },
  });

  return { init, gate, handleAuthApi, status, summary, clientInfo: client, setCookie, note, track };
};
