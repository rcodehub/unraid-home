'use strict';
/*
 * Cloudflare setup helper (optional). For your main domain it can:
 *   dns     add one wildcard record  *.example.com  ->  <tunnel-id>.cfargotunnel.com  (proxied)
 *   tunnel  add one ingress rule to your tunnel:  *.example.com  ->  your Nginx Proxy Manager address
 *   access  (only if CLOUDFLARE_ACCESS_EMAILS is set) put a Cloudflare Access login in front of *.example.com
 *
 * It only ever ADDS what is missing. Existing records, rules and apps are never edited or deleted, and the
 * tunnel's other ingress rules and its catch-all stay exactly as they are. Everything is previewed first.
 * Not needed when a tunnel already works: then the settings are only worth filling in for the tunnel-health line
 * (a token with Cloudflare Tunnel: Read is enough for that). Use an API token limited to what docs/internet-access.md lists.
 *
 * Note: this follows Cloudflare's documented v4 API but has not been run against a live account by the author.
 */
const https = require('https');
const http = require('http');

module.exports = function createCloudflare(opts) {
  let base = null;
  try { base = new URL(opts.apiBase || 'https://api.cloudflare.com/client/v4'); } catch { /* ignore */ }
  const configured = !!(base && opts.token && opts.accountId && opts.tunnelId);
  const emails = (opts.accessEmails || []).filter(Boolean);
  const tunnelHost = `${opts.tunnelId}.cfargotunnel.com`;
  const service = opts.service;

  function call(method, path, body) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const headers = { Accept: 'application/json', Authorization: `Bearer ${opts.token}` };
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
      const mod = base.protocol === 'https:' ? https : http;
      const req = mod.request({
        hostname: base.hostname, port: base.port || undefined, path: base.pathname.replace(/\/+$/, '') + path, method, headers, timeout: 20000,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
          if (res.statusCode >= 200 && res.statusCode < 300 && json && json.success !== false) return resolve(json.result);
          const msg = json && json.errors && json.errors[0] ? json.errors[0].message : `HTTP ${res.statusCode}`;
          const hint = res.statusCode === 403 ? ' (the API token is missing a permission for this)' : res.statusCode === 401 ? ' (the API token was refused)' : '';
          reject(new Error(`Cloudflare: ${msg}${hint}`));
        });
      });
      req.on('timeout', () => req.destroy(new Error('Cloudflare did not answer in time')));
      req.on('error', (e) => reject(new Error(e.message.startsWith('Cloudflare') ? e.message : `Could not reach Cloudflare: ${e.code || e.message}`)));
      if (data) req.write(data);
      req.end();
    });
  }

  async function zoneFor(domain) {
    if (opts.zoneId) return opts.zoneId;
    const labels = domain.split('.');
    for (let i = 0; i <= labels.length - 2; i++) {
      const name = labels.slice(i).join('.');
      const r = await call('GET', `/zones?name=${encodeURIComponent(name)}`);
      if (r && r[0]) return r[0].id;
    }
    throw new Error(`Cloudflare has no zone for ${domain}. Is the domain added to this account (and does the token cover it)?`);
  }

  const wild = (domain) => `*.${domain}`;
  const ingressPath = () => `/accounts/${opts.accountId}/cfd_tunnel/${opts.tunnelId}/configurations`;

  async function dnsState(domain) {
    const zone = await zoneFor(domain);
    const rows = (await call('GET', `/zones/${zone}/dns_records?name=${encodeURIComponent(wild(domain))}`)) || [];
    const lookup = { zone };
    if (!rows.length) return { ...lookup, status: 'new', detail: `Add CNAME ${wild(domain)} → ${tunnelHost} (proxied)` };
    const r = rows.find((x) => x.type === 'CNAME' && x.content === tunnelHost);
    if (r) return { ...lookup, status: 'exists', detail: r.proxied ? 'Already in place' : 'Already in place (but not proxied; Cloudflare needs it proxied for tunnels)' };
    return { ...lookup, status: 'differs', detail: `${wild(domain)} already exists and points somewhere else (${rows[0].type} ${rows[0].content}). Not changed.` };
  }

  async function tunnelState(domain) {
    const res = await call('GET', ingressPath());
    const config = (res && res.config) || {};
    const ingress = Array.isArray(config.ingress) ? config.ingress : [];
    const rule = ingress.find((r) => r.hostname === wild(domain));
    if (!rule) return { config, ingress, status: 'new', detail: `Add rule ${wild(domain)} → ${service} (other rules and the catch-all stay as they are)` };
    if (rule.service === service) return { config, ingress, status: 'exists', detail: 'Already in place' };
    return { config, ingress, status: 'differs', detail: `A rule for ${wild(domain)} already sends traffic to ${rule.service}. Not changed.` };
  }

  async function accessState(domain) {
    const apps = (await call('GET', `/accounts/${opts.accountId}/access/apps`)) || [];
    const a = apps.find((x) => x.domain === wild(domain) || (x.self_hosted_domains || []).includes(wild(domain)));
    if (a) return { status: 'exists', detail: `Already protected by the Access app “${a.name}”` };
    return { status: 'new', detail: `Add an Access app for ${wild(domain)} that only lets in: ${emails.join(', ')}. Everything under the domain will ask for a login, including apps that have their own mobile apps.` };
  }

  async function plan(domain) {
    const out = [];
    const run = async (step, label, fn) => {
      try { const s = await fn(domain); out.push({ step, label, status: s.status, detail: s.detail }); } catch (e) { out.push({ step, label, status: 'error', detail: e.message }); }
    };
    if (emails.length) await run('access', 'Cloudflare Access login', accessState);
    await run('tunnel', 'Tunnel rule', tunnelState);
    await run('dns', 'DNS wildcard record', dnsState);
    return { domain, service, tunnelHost, rows: out };
  }

  // Applies only steps that are currently "new", safest order first (login, then route, then public DNS).
  async function apply(domain, steps) {
    const want = new Set(steps && steps.length ? steps : ['access', 'tunnel', 'dns']);
    const results = [];
    const step = async (name, fn) => {
      if (!want.has(name)) return;
      try { results.push({ step: name, ok: true, detail: await fn() }); } catch (e) { results.push({ step: name, ok: false, detail: e.message }); }
    };
    if (emails.length) {
      await step('access', async () => {
        const s = await accessState(domain);
        if (s.status !== 'new') return 'Skipped: ' + s.detail;
        const app = await call('POST', `/accounts/${opts.accountId}/access/apps`, {
          name: `Server Home (${wild(domain)})`, domain: wild(domain), type: 'self_hosted', session_duration: '24h', app_launcher_visible: false,
        });
        await call('POST', `/accounts/${opts.accountId}/access/apps/${app.id}/policies`, {
          name: 'Allowed people', decision: 'allow', precedence: 1, include: emails.map((email) => ({ email: { email } })),
        });
        return `Created Access app for ${wild(domain)}`;
      });
    }
    await step('tunnel', async () => {
      const s = await tunnelState(domain);
      if (s.status !== 'new') return 'Skipped: ' + s.detail;
      const catchAll = s.ingress.length && !s.ingress[s.ingress.length - 1].hostname ? s.ingress[s.ingress.length - 1] : { service: 'http_status:404' };
      const ingress = [...s.ingress.filter((r) => r !== catchAll), { hostname: wild(domain), service }, catchAll];
      await call('PUT', ingressPath(), { config: { ...s.config, ingress } });
      return `Added rule ${wild(domain)} → ${service}`;
    });
    await step('dns', async () => {
      const s = await dnsState(domain);
      if (s.status !== 'new') return 'Skipped: ' + s.detail;
      await call('POST', `/zones/${s.zone}/dns_records`, { type: 'CNAME', name: wild(domain), content: tunnelHost, proxied: true, ttl: 1, comment: 'Created by Server Home' });
      return `Added ${wild(domain)} → ${tunnelHost}`;
    });
    return results;
  }

  // Is the API token good and does the tunnel exist? Used for the connection chip on the page.
  async function check() {
    if (!configured) return { configured: false };
    const t = await call('GET', `/accounts/${opts.accountId}/cfd_tunnel/${opts.tunnelId}`);
    if (!t || !t.id) throw new Error('Cloudflare does not know that tunnel id for this account');
    const conns = Array.isArray(t.connections) ? t.connections.length : 0;
    const state = String(t.status || '').toLowerCase();
    return {
      configured: true,
      name: t.name || opts.tunnelId,
      status: state,              // healthy | degraded | down | inactive
      connections: conns,
      detail: `Tunnel “${t.name || opts.tunnelId}” is ${state || 'unknown'}${conns ? `, ${conns} connection${conns === 1 ? '' : 's'}` : ''}`,
    };
  }

  return { configured, service, tunnelHost, accessEmails: emails, plan, apply, check };
};
