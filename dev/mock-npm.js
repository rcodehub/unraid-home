'use strict';
// Tiny fake of Nginx Proxy Manager's REST API, for testing the sync without a real NPM.
// Usage: NPM_MOCK_PORT=7818 node dev/mock-npm.js     (login: admin@example.com / changeme)
const http = require('http');

const PORT = parseInt(process.env.NPM_MOCK_PORT || '7818', 10);
const USER = 'admin@example.com', PASS = 'changeme';
const ALLOWED = new Set(['domain_names', 'forward_scheme', 'forward_host', 'forward_port', 'certificate_id', 'ssl_forced', 'hsts_enabled',
  'hsts_subdomains', 'http2_support', 'block_exploits', 'caching_enabled', 'allow_websocket_upgrade', 'access_list_id', 'advanced_config',
  'enabled', 'meta', 'locations']);

let nextId = 2;
const hosts = [
  { id: 1, domain_names: ['grafana.home.example.com'], forward_scheme: 'http', forward_host: '192.168.1.10', forward_port: 3001, enabled: true },
];
const TOKEN = 'mock-token-abc';
const log = [];

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = null;
    try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null; } catch { /* ignore */ }
    const out = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    log.push(`${req.method} ${req.url}`);
    if (req.url === '/__log') return out(200, log);
    if (req.url === '/__hosts') return out(200, hosts);
    if (req.url === '/api/tokens' && req.method === 'POST') {
      if (body && body.identity === USER && body.secret === PASS) return out(200, { token: TOKEN, expires: new Date(Date.now() + 3600e3).toISOString() });
      return out(401, { error: { message: 'Invalid email or password', code: 401 } });
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return out(401, { error: { message: 'Unauthorized' } });
    if (req.url === '/api/nginx/proxy-hosts' && req.method === 'GET') return out(200, hosts);
    if (req.url === '/api/nginx/proxy-hosts' && req.method === 'POST') {
      const bad = Object.keys(body || {}).find((k) => !ALLOWED.has(k));
      if (bad) return out(400, { error: { message: `data must NOT have additional properties (${bad})` } });
      for (const k of ['domain_names', 'forward_scheme', 'forward_host', 'forward_port']) {
        if (!(body && k in body)) return out(400, { error: { message: `data must have required property '${k}'` } });
      }
      if (body.domain_names.some((d) => /^bad\./.test(d))) return out(400, { error: { message: 'Domain is not allowed' } });
      const h = { id: nextId++, ...body, enabled: true };
      hosts.push(h);
      return out(201, h);
    }
    const del = req.url.match(/^\/api\/nginx\/proxy-hosts\/(\d+)$/);
    // Like NPM: an update may send any subset of a host's fields; a name another host has is refused.
    if (del && req.method === 'PUT') {
      const h = hosts.find((x) => x.id === Number(del[1]));
      if (!h) return out(404, { error: { message: 'Not Found' } });
      const bad = Object.keys(body || {}).find((k) => !ALLOWED.has(k));
      if (bad) return out(400, { error: { message: `data must NOT have additional properties (${bad})` } });
      const taken = (body.domain_names || []).find((d) => hosts.some((x) => x.id !== h.id && (x.domain_names || []).includes(d)));
      if (taken) return out(400, { error: { message: `${taken} is already in use` } });
      Object.assign(h, body);
      return out(200, h);
    }
    if (del && req.method === 'DELETE') {
      const i = hosts.findIndex((h) => h.id === Number(del[1]));
      if (i < 0) return out(404, { error: { message: 'Not Found' } });
      hosts.splice(i, 1);
      return out(200, true);
    }
    return out(404, { error: { message: 'Not found' } });
  });
});
server.listen(PORT, () => console.log(`mock NPM on :${PORT}`));
