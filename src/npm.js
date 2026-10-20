'use strict';
/*
 * Nginx Proxy Manager sync.
 *
 * Talks to NPM's own REST API (the one its web UI uses), so the hosts it creates show up in NPM exactly
 * like ones you made by hand. It only ever LISTS hosts and CREATES missing ones. It never edits or deletes
 * anything, and never touches a domain that already exists.
 *
 * The NPM address and login come from environment variables only (never from the page or settings.json).
 */
const http = require('http');
const https = require('https');

const MAX_BODY = 5 * 1024 * 1024;

module.exports = function createNpm(opts) {
  let base = null;
  try {
    if (opts.url) {
      const u = new URL(/^https?:\/\//i.test(opts.url) ? opts.url : `http://${opts.url}`);
      if (/^https?:$/.test(u.protocol)) base = u;
    }
  } catch { /* leave null: not configured */ }

  const configured = !!(base && opts.identity && opts.secret);
  const forwardHost = opts.forwardHost || (base ? base.hostname : '');
  const prefix = base ? base.pathname.replace(/\/+$/, '') : '';

  let token = null;
  let tokenExp = 0;

  function request(method, apiPath, body, bearer) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const headers = { Accept: 'application/json' };
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      const mod = base.protocol === 'https:' ? https : http;
      const req = mod.request({
        hostname: base.hostname, port: base.port || undefined, path: prefix + apiPath, method, headers,
        timeout: 15000, rejectUnauthorized: !opts.insecure,
      }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY) { req.destroy(new Error('Nginx Proxy Manager sent an unexpectedly large reply')); return; }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
          resolve({ status: res.statusCode, json });
        });
      });
      req.on('timeout', () => req.destroy(new Error('Nginx Proxy Manager did not answer in time')));
      req.on('error', (e) => reject(new Error(`Could not reach Nginx Proxy Manager at ${base.origin}: ${e.code || e.message}`)));
      if (data) req.write(data);
      req.end();
    });
  }

  const apiError = (r, what) => {
    const m = r.json && r.json.error && r.json.error.message;
    return new Error(`${what}: ${m ? String(m).slice(0, 300) : `HTTP ${r.status}`}`);
  };

  async function login() {
    token = null;
    const r = await request('POST', '/api/tokens', { identity: opts.identity, secret: opts.secret });
    if (r.status === 200 && r.json && r.json.requires_2fa) {
      throw new Error('That Nginx Proxy Manager user has two-factor login on. Create a separate user for this app without 2FA.');
    }
    if (r.status !== 200 || !r.json || !r.json.token) {
      // 404/405 means something answered but has no login API there: nearly always NPM_URL pointing at the
      // proxy side (port 80/443) or at another app, instead of NPM's admin page (port 81 in the container).
      if (r.status === 404 || r.status === 405) {
        throw new Error(`${base.origin}${prefix} answered HTTP ${r.status} for the login, so it is not the Nginx Proxy Manager admin API. NPM_URL must be the address you open NPM's own admin page on (its port 81 inside the container, often :7818 on Unraid), not the port it serves your proxied sites on.`);
      }
      throw apiError(r, r.status === 401 || r.status === 400 ? 'Nginx Proxy Manager rejected the login (check NPM_USER / NPM_PASSWORD)' : 'Nginx Proxy Manager login failed');
    }
    token = r.json.token;
    const exp = Date.parse(r.json.expires);
    tokenExp = Number.isFinite(exp) ? exp : Date.now() + 30 * 60 * 1000;
  }

  async function call(method, apiPath, body) {
    if (!token || Date.now() > tokenExp - 60 * 1000) await login();
    let r = await request(method, apiPath, body, token);
    if (r.status === 401) { await login(); r = await request(method, apiPath, body, token); }
    return r;
  }

  async function existing() {
    const r = await call('GET', '/api/nginx/proxy-hosts');
    if (r.status !== 200 || !Array.isArray(r.json)) throw apiError(r, 'Could not list proxy hosts');
    const map = new Map();
    for (const h of r.json) {
      for (const d of h.domain_names || []) {
        const k = String(d).toLowerCase();
        if (!map.has(k)) map.set(k, h);
      }
    }
    return map;
  }

  /*
   * items: [{ id, name, domain, scheme, host, port }]
   * status: new | exists | differs (domain taken, sends traffic elsewhere) | duplicate (two apps want one domain)
   */
  async function plan(items) {
    const have = await existing();
    const seen = new Set();
    const rows = items.map((it) => {
      const row = { id: it.id, name: it.name, domain: it.domain, target: `${it.scheme}://${it.host}:${it.port}`, status: 'new', detail: '' };
      if (seen.has(it.domain)) { row.status = 'duplicate'; row.detail = 'Another container already wants this address'; return row; }
      seen.add(it.domain);
      const h = have.get(it.domain);
      if (h) {
        const same = String(h.forward_host).toLowerCase() === String(it.host).toLowerCase() && Number(h.forward_port) === it.port;
        row.status = same ? 'exists' : 'differs';
        if (!same) row.detail = `Nginx Proxy Manager sends it to ${h.forward_scheme}://${h.forward_host}:${h.forward_port}. Left unchanged.`;
      }
      return row;
    });
    const counts = { new: 0, exists: 0, differs: 0, duplicate: 0 };
    for (const r of rows) counts[r.status] += 1;
    return { rows, counts };
  }

  let busy = false;

  // Creates the missing hosts (all of them, or only the ids given). Returns per-host results.
  async function create(items, only) {
    if (busy) throw new Error('A sync is already running');
    busy = true;
    try {
      const { rows } = await plan(items);
      const byId = new Map(items.map((i) => [i.id, i]));
      const results = [];
      for (const row of rows) {
        if (row.status !== 'new' || (only && !only.has(row.id))) continue;
        const it = byId.get(row.id);
        const body = {
          domain_names: [it.domain],
          forward_scheme: it.scheme,
          forward_host: it.host,
          forward_port: it.port,
          allow_websocket_upgrade: true,
          block_exploits: true,
          caching_enabled: false,
          // TLS ends at Cloudflare; the tunnel reaches NPM over plain HTTP, so no certificate and no forced redirect here.
          certificate_id: 0,
          ssl_forced: false,
          http2_support: false,
          hsts_enabled: false,
          hsts_subdomains: false,
          access_list_id: opts.accessListId || 0,
          advanced_config: '',
          meta: {},
          locations: [],
        };
        try {
          const r = await call('POST', '/api/nginx/proxy-hosts', body);
          if (r.status >= 200 && r.status < 300) results.push({ id: row.id, domain: row.domain, ok: true });
          else results.push({ id: row.id, domain: row.domain, ok: false, error: apiError(r, 'Nginx Proxy Manager refused it').message });
        } catch (e) {
          results.push({ id: row.id, domain: row.domain, ok: false, error: e.message });
        }
      }
      return results;
    } finally {
      busy = false;
    }
  }

  // Can we reach Nginx Proxy Manager and does the login work? Used for the connection chip on the page.
  async function check() {
    if (!configured) return { configured: false };
    const r = await call('GET', '/api/nginx/proxy-hosts');
    if (r.status !== 200 || !Array.isArray(r.json)) throw apiError(r, 'Signed in, but could not list proxy hosts (does that user have Proxy Hosts: Manage?)');
    const enabled = r.json.filter((h) => h.enabled !== 0 && h.enabled !== false).length;
    return {
      configured: true,
      hosts: r.json.length,
      detail: `Signed in to ${base.origin}${prefix} · ${r.json.length} proxy host${r.json.length === 1 ? '' : 's'}${enabled !== r.json.length ? ` (${enabled} enabled)` : ''}`,
    };
  }

  return {
    configured, forwardHost, plan, create, check,
    displayUrl: base ? base.origin + prefix : '',
  };
};
