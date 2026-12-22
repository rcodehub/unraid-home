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
    Labels: { 'net.unraid.docker.managed': 'dockerman', 'net.unraid.docker.webui': 'http://[IP]:[PORT:8989]/', 'net.unraid.docker.tailscale.hostname': 'TV', 'net.unraid.docker.tailscale.webui': 'https://[hostname][magicdns]/', 'net.unraid.docker.icon': ICON('sonarr') },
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
    Labels: { 'net.unraid.docker.webui': 'http://[IP]:[PORT:7878]/', 'tsdproxy.enable': 'true', 'net.unraid.docker.icon': ICON('radarr') },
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
  // Usage, inspect, logs, images, disk and events, enough for src/insights.js. MOCK_DENY_EXTRA=1 refuses them, as a
  // socket proxy with only CONTAINERS=1 does for events and disk space.
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const one = /^\/containers\/([^/?]+)\/(stats|json|logs)/.exec(req.url);
  if (one) {
    const n = decodeURIComponent(one[1]), c = current().find((x) => x.Names[0] === '/' + n), now = Date.now();
    if (!c) { res.writeHead(404); return res.end('{"message":"No such container"}'); }
    if (one[2] === 'stats') { // steady load: 5% of the server, 2 MB/s in, 1 MB/s out, 200 MB of which 50 MB is cache
      const el = now - 1.7e12;
      return json({ read: new Date(now).toISOString(), cpu_stats: { cpu_usage: { total_usage: el * 5e4 }, system_cpu_usage: el * 1e6 }, memory_stats: { usage: 200e6, stats: { inactive_file: 50e6 } }, ...(c.HostConfig.NetworkMode === 'host' ? {} : { networks: { eth0: { rx_bytes: el * 2000, tx_bytes: el * 1000 } } }) });
    }
    if (one[2] === 'logs') {
      const line = Buffer.from(`hello from ${n}\n`), head = Buffer.alloc(8);
      head[0] = 1; head.writeUInt32BE(line.length, 4);
      res.writeHead(200); return res.end(Buffer.concat([head, line]));
    }
    const up = c.State === 'running';
    return json({ Created: '2026-10-01T00:00:00Z', Image: 'sha256:1', RestartCount: n === 'sonarr' ? 5 : 0, Config: { Image: c.Image, Env: ['API_KEY=do-not-show'] },
      State: { Running: up, ExitCode: up ? 0 : n === 'radarr' ? 1 : 0, OOMKilled: false, StartedAt: new Date(now - 3600e3).toISOString(), FinishedAt: '2026-10-02T00:00:00Z' },
      HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Memory: 0 }, Mounts: [{ Type: 'bind', Source: `/mnt/user/appdata/${n}`, Destination: '/config', RW: true }],
      NetworkSettings: { Ports: { '80/tcp': [{ HostPort: '8080' }, { HostPort: '8080' }] }, Networks: { bridge: { IPAddress: '172.17.0.2' } } } });
  }
  if (req.url === '/images/json') return json([{ Id: 'sha256:1', Created: 1790000000 }]);
  if (/^\/(system\/df|events)/.test(req.url) && process.env.MOCK_DENY_EXTRA) { res.writeHead(403); return res.end('forbidden'); }
  if (req.url === '/system/df') return json({ LayersSize: 10e9, Images: [{ Containers: 0, Size: 3e9, SharedSize: 1e9 }], Containers: [], Volumes: [], BuildCache: [] });
  if (req.url.startsWith('/events')) { // stays open, like the real one
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const say = (name, Action, exitCode, ago) => res.write(`${JSON.stringify({ Type: 'container', Action, Actor: { Attributes: { name, exitCode } }, timeNano: (Date.now() - ago) * 1e6 })}\n`);
    say('sonarr', 'die', '0', 5000); say('sonarr', 'start', undefined, 4000);
    return;
  }
  res.writeHead(404); res.end('{"message":"not found"}');
}).listen(SOCK, () => console.log(`Mock Docker API on ${SOCK}`));
