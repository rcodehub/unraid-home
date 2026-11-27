'use strict';
// Fake Docker API on a unix socket, with Unraid-style containers, for local development.
// Usage: npm run mock   (in one terminal)   then   npm run dev   (in another)
const http = require('http');
const fs = require('fs');
const os = require('os');

const SOCK = process.env.MOCK_SOCK || '/tmp/mock-docker.sock';
const ICON = (n) => `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${n}.png`;

const containers = [
  { // Unraid template, bridge network, mapped port
    Id: 'a1'.repeat(32), Names: ['/plex'], Image: 'lscr.io/linuxserver/plex:latest', State: 'running', Status: 'Up 3 days',
    HostConfig: { NetworkMode: 'host' }, Ports: [],
    Labels: { 'net.unraid.docker.managed': 'dockerman', 'net.unraid.docker.webui': 'http://[IP]:[PORT:32400]/web/index.html', 'net.unraid.docker.icon': ICON('plex') },
    NetworkSettings: { Networks: { host: { IPAddress: '' } } },
  },
  {
    Id: 'b2'.repeat(32), Names: ['/sonarr'], Image: 'lscr.io/linuxserver/sonarr:latest', State: 'running', Status: 'Up 3 days',
    HostConfig: { NetworkMode: 'bridge' },
    Ports: [{ IP: '0.0.0.0', PrivatePort: 8989, PublicPort: 18989, Type: 'tcp' }, { IP: '::', PrivatePort: 8989, PublicPort: 18989, Type: 'tcp' }],
    Labels: { 'net.unraid.docker.managed': 'dockerman', 'net.unraid.docker.webui': 'http://[IP]:[PORT:8989]/', 'net.unraid.docker.icon': ICON('sonarr') },
    NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.3' } } },
  },
  { // br0 / macvlan: own LAN IP, no published ports
    Id: 'c3'.repeat(32), Names: ['/pihole'], Image: 'pihole/pihole:latest', State: 'running', Status: 'Up 12 hours',
    HostConfig: { NetworkMode: 'br0' }, Ports: [],
    Labels: { 'net.unraid.docker.managed': 'dockerman', 'net.unraid.docker.webui': 'http://[IP]/admin', 'net.unraid.docker.icon': ICON('pi-hole') },
    NetworkSettings: { Networks: { br0: { IPAddress: '192.168.1.53' } } },
  },
  { // No Unraid labels: URL guessed from ports, icon from CDN by image name
    Id: 'd4'.repeat(32), Names: ['/grafana'], Image: 'grafana/grafana:11.2.0', State: 'running', Status: 'Up 1 hour',
    HostConfig: { NetworkMode: 'bridge' },
    Ports: [{ IP: '0.0.0.0', PrivatePort: 3000, PublicPort: 3001, Type: 'tcp' }],
    Labels: { 'homepage.group': 'Monitoring' }, NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.5' } } },
  },
  { // Stopped
    Id: 'e5'.repeat(32), Names: ['/radarr'], Image: 'lscr.io/linuxserver/radarr:latest', State: 'exited', Status: 'Exited (0) 2 days ago',
    HostConfig: { NetworkMode: 'bridge' }, Ports: [],
    Labels: { 'net.unraid.docker.webui': 'http://[IP]:[PORT:7878]/', 'net.unraid.docker.icon': ICON('radarr') },
    NetworkSettings: { Networks: { bridge: { IPAddress: '' } } },
  },
  { // Background service, no ports, unknown icon -> letter avatar
    Id: 'f6'.repeat(32), Names: ['/backup-worker'], Image: 'someone/backup-worker:1.0', State: 'running', Status: 'Up 5 days',
    HostConfig: { NetworkMode: 'bridge' }, Ports: [], Labels: {}, NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.7' } } },
  },
  { // Explicitly hidden with a label
    Id: '07'.repeat(32), Names: ['/redis'], Image: 'redis:7', State: 'running', Status: 'Up 5 days',
    HostConfig: { NetworkMode: 'bridge' }, Ports: [{ PrivatePort: 6379, Type: 'tcp' }],
    Labels: { 'homepage.hide': 'true' }, NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.8' } } },
  },
  { // This homepage itself: Docker sets a container's hostname to its short id, so it is found by that
    Id: os.hostname() + '0'.repeat(52),
    Names: ['/unraid-home'], Image: 'ghcr.io/rcodehub/unraid-home:latest', State: 'running', Status: 'Up 2 hours',
    HostConfig: { NetworkMode: 'bridge' }, Ports: [{ IP: '0.0.0.0', PrivatePort: 8080, PublicPort: 8484, Type: 'tcp' }],
    Labels: { 'net.unraid.docker.managed': 'dockerman', 'net.unraid.docker.webui': 'http://[IP]:[PORT:8080]/' },
    NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.9' } } },
  },
];

// Simulate changes: MOCK_DROP=radarr,grafana (uninstalled)  MOCK_STOP=sonarr (stopped, ports gone)
const drop = new Set((process.env.MOCK_DROP || '').split(',').filter(Boolean));
const stop = new Set((process.env.MOCK_STOP || '').split(',').filter(Boolean));
const sick = new Set((process.env.MOCK_UNHEALTHY || '').split(',').filter(Boolean)); // MOCK_UNHEALTHY=grafana
function current() {
  return containers
    .filter((c) => !drop.has(c.Names[0].slice(1)))
    .map((c) => (stop.has(c.Names[0].slice(1)) ? { ...c, State: 'exited', Status: 'Exited (0) 1 minute ago', Ports: [] }
      : sick.has(c.Names[0].slice(1)) ? { ...c, Status: 'Up 1 hour (unhealthy)' } : c));
}

try { fs.unlinkSync(SOCK); } catch {}
http.createServer((req, res) => {
  // Test control: /__ctl?stop=sonarr&start=radarr changes things while running
  if (req.url.startsWith('/__ctl')) {
    const q = new URL(req.url, 'http://x').searchParams;
    for (const n of (q.get('stop') || '').split(',').filter(Boolean)) stop.add(n);
    for (const n of (q.get('start') || '').split(',').filter(Boolean)) stop.delete(n);
    res.writeHead(200); return res.end('ok');
  }
  const act = req.method === 'POST' && req.url.match(/^\/containers\/([^/?]+)\/(start|stop|restart)/);
  if (act) { // simulate Docker's start/stop/restart (MOCK_DENY=1 answers 403 like a locked-down socket proxy)
    if (process.env.MOCK_DENY) { res.writeHead(403); return res.end('forbidden'); }
    const n = decodeURIComponent(act[1]);
    const c = containers.find((x) => x.Names[0] === '/' + n);
    if (!c) { res.writeHead(404); return res.end('{"message":"No such container"}'); }
    const stopped = stop.has(n) || c.State !== 'running' && !stop.has(n) && false;
    if (act[2] === 'start') { if (!stop.has(n) && c.State === 'running') { res.writeHead(304); return res.end(); } stop.delete(n); c.State = 'running'; c.Status = 'Up 1 second'; }
    if (act[2] === 'stop') { if (stop.has(n) || c.State !== 'running') { res.writeHead(304); return res.end(); } stop.add(n); }
    res.writeHead(204); return res.end();
  }
  if (req.url.startsWith('/containers/json')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(current()));
  }
  res.writeHead(404); res.end('{"message":"not found"}');
}).listen(SOCK, () => console.log(`Mock Docker API on ${SOCK}`));
