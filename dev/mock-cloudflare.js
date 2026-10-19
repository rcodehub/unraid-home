'use strict';
// Fake Cloudflare API for testing cloudflare.js without an account. node dev/mock-cloudflare.js  (port 17900)
const http = require('http');
const state = {
  zones: [{ id: 'z1', name: 'example.com' }], dns: [],
  tunnel: { config: { ingress: [{ hostname: 'plex.example.com', service: 'http://192.168.5.105:32400' }, { service: 'http_status:404' }] } },
  access: [], policies: [],
};
const ok = (res, result, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true, errors: [], result })); };
const bad = (res, code, msg) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, errors: [{ message: msg }], result: null })); };
http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer testtoken') return bad(res, 401, 'Invalid token');
  const u = new URL(req.url, 'http://x');
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const b = body ? JSON.parse(body) : {};
    const p = u.pathname.replace(/^\/client\/v4/, '');
    if (u.pathname === '/__state') return ok(res, state);
    if (p === '/zones') return ok(res, state.zones.filter((z) => z.name === u.searchParams.get('name')));
    if (p === '/zones/z1/dns_records' && req.method === 'GET') return ok(res, state.dns.filter((r) => r.name === u.searchParams.get('name')));
    if (p === '/zones/z1/dns_records' && req.method === 'POST') { const r = { id: 'r' + state.dns.length, ...b }; state.dns.push(r); return ok(res, r); }
    if (/\/cfd_tunnel\/t1$/.test(p)) return ok(res, { id: 't1', name: 'home', status: 'healthy', connections: [{ id: 'c1' }, { id: 'c2' }] });
    if (/\/cfd_tunnel\/t1\/configurations$/.test(p)) {
      if (req.method === 'GET') return ok(res, state.tunnel);
      state.tunnel = { config: b.config }; return ok(res, state.tunnel);
    }
    if (/\/access\/apps$/.test(p)) {
      if (req.method === 'GET') return ok(res, state.access);
      const a = { id: 'a' + state.access.length, ...b }; state.access.push(a); return ok(res, a);
    }
    if (/\/access\/apps\/[^/]+\/policies$/.test(p)) { state.policies.push(b); return ok(res, b); }
    bad(res, 404, 'No route ' + req.method + ' ' + p);
  });
}).listen(Number(process.env.CF_MOCK_PORT || 17900), '127.0.0.1', () => console.log('mock cloudflare up'));
