'use strict';
/*
 * One- or two-sentence summaries of what a container is, shown when you hover over its tile.
 * Where each one comes from, first match wins:
 *   1. the container label  homepage.summary
 *   2. the Overview text of its Unraid template (if the templates folder is mounted at /templates)
 *      (the same templates also say which containers have Tailscale turned on; see tailscaleOf)
 *   3. the image's own description label (org.opencontainers.image.description and friends)
 *   4. a built-in list of popular self-hosted apps
 * You can always replace the text for a tile in Edit mode.
 */
const fs = require('fs');
const path = require('path');

const MAX = 240;

const NAMED = {
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', times: '×', deg: '°', eacute: 'é',
};

// Turns HTML entities (&amp; &#13; &#x27; ...) into text. Done up to three times because templates are sometimes
// double-encoded (&amp;#13;). Unknown entities are dropped.
function decode(s) {
  let out = String(s);
  for (let n = 0; n < 3 && out.includes('&'); n++) {
    const next = out
      .replace(/&#(\d{1,7});?/g, (_, d) => cp(parseInt(d, 10)))
      .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h) => cp(parseInt(h, 16)))
      .replace(/&([a-z][a-z0-9]{1,10});/gi, (m, name) => (name.toLowerCase() in NAMED ? NAMED[name.toLowerCase()] : ''));
    if (next === out) break;
    out = next;
  }
  return out;
}

function cp(n) {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return ' ';
  if (n < 32 || (n >= 127 && n < 160)) return ' ';   // tabs, carriage returns, other control characters
  return String.fromCodePoint(n);
}

// Plain, short text from whatever markup an Overview or label contains.
function clean(text, max = MAX) {
  let s = decode(String(text || ''));
  s = s.replace(/<\s*br\s*\/?>|\[\s*br\s*\/?\s*\]/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[\/?(?:b|i|u|center|center|size|color|a|url|img|li|ul|ol|h\d)[^\]]*\]/gi, ' ')
    .replace(/https?:\/\/\S+/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (end > max * 0.45) return cut.slice(0, end + 1);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).replace(/[\s,;:.-]+$/, '')}…`;
}

/* ------------------------------------------------------------ Unraid templates */

let tplCache = { at: 0, dir: '', list: [] };

function readTemplates(dir) {
  if (!dir) return [];
  if (tplCache.dir === dir && Date.now() - tplCache.at < 60e3) return tplCache.list;
  const list = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.xml')) continue;
      try {
        const file = path.join(dir, f);
        if (fs.statSync(file).size > 300 * 1024) continue;
        const x = fs.readFileSync(file, 'utf8');
        const tag = (t) => { const m = x.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1] : ''; };
        // Only these tags are ever read: name, repository, overview, category and the Tailscale settings.
        // The rest of a template (ports, paths, variables) can hold secrets, so it is never looked at.
        const name = decode(tag('Name')).trim().toLowerCase();
        const repo = decode(tag('Repository')).trim().toLowerCase().replace(/:[^:/]*$/, '');
        const overview = clean(tag('Overview'));
        const categories = decode(tag('Category')).split(/\s+/).map((c) => c.split(':')[0].replace(/([a-z])([A-Z])/g, '$1 $2')).filter(Boolean);
        // Tailscale turned on for this container in Unraid (Docker > Edit > Use Tailscale).
        const ts = /^\s*true\s*$/i.test(tag('TailscaleEnabled')) ? {
          host: decode(tag('TailscaleHostname')).trim().toLowerCase(),
          serve: decode(tag('TailscaleServe')).trim().toLowerCase(),
          webui: decode(tag('TailscaleWebUI')).trim().slice(0, 300),
          port: decode(tag('TailscaleServePort')).trim(),
        } : null;
        if (name || repo) list.push({ name, repo, overview, categories: [...new Set(categories)].slice(0, 3), ts });
      } catch { /* skip unreadable template */ }
    }
  } catch { /* folder not mounted */ }
  tplCache = { at: Date.now(), dir, list };
  return list;
}

/* ------------------------------------------------------------ built-in list */

const KNOWN = {
  plex: 'Media server for your movies, TV, music and photos, with apps for nearly every device.',
  jellyfin: 'Free, open-source media server for streaming your own movies, shows and music.',
  emby: 'Media server that organizes and streams your personal video and music library.',
  sonarr: 'Finds, downloads and organizes TV episodes automatically as they air.',
  radarr: 'Finds, downloads and organizes movies automatically.',
  lidarr: 'Music collection manager that finds and organizes albums for you.',
  readarr: 'Book and audiobook collection manager.',
  bazarr: 'Downloads and manages subtitles for Sonarr and Radarr libraries.',
  prowlarr: 'Manages your torrent and Usenet indexers for Sonarr, Radarr and friends in one place.',
  jackett: 'Translates indexer searches from many torrent trackers into one API for your media apps.',
  flaresolverr: 'Proxy that gets Prowlarr/Jackett past Cloudflare challenges on indexer sites.',
  overseerr: 'Request management: lets people ask for movies and shows, then hands them to Sonarr/Radarr.',
  jellyseerr: 'Request management for Jellyfin and Plex users, connected to Sonarr and Radarr.',
  ombi: 'Lets your users request movies and TV shows for your media server.',
  tautulli: 'Monitors Plex: who is watching, history, statistics and notifications.',
  qbittorrent: 'BitTorrent client with a web interface.',
  qbittorrentvpn: 'BitTorrent client (qBittorrent) routed through a VPN connection.',
  deluge: 'Lightweight BitTorrent client with a web interface.',
  transmission: 'Simple, lightweight BitTorrent client.',
  sabnzbd: 'Usenet downloader that automatically fetches and unpacks binaries.',
  nzbget: 'Efficient Usenet downloader.',
  homeassistant: 'Home automation hub that controls and automates your smart devices locally.',
  'home-assistant': 'Home automation hub that controls and automates your smart devices locally.',
  nextcloud: 'Your own cloud: file sync and sharing, calendar, contacts and more.',
  syncthing: 'Continuous peer-to-peer file synchronization between your devices.',
  duplicati: 'Encrypted, scheduled backups to local or cloud storage.',
  pihole: 'Network-wide ad and tracker blocker that works as your DNS server.',
  adguardhome: 'Network-wide ad, tracker and malware blocker with DNS filtering.',
  unbound: 'Validating, recursive DNS resolver.',
  wireguard: 'Fast, modern VPN for reaching your network remotely.',
  'openvpn-as': 'OpenVPN Access Server: VPN for remote access to your network.',
  nginx: 'Web server and reverse proxy.',
  'nginx-proxy-manager': 'Reverse proxy with a friendly web UI and free SSL certificates.',
  swag: 'Secure Web Application Gateway: nginx reverse proxy with automatic SSL certificates.',
  traefik: 'Reverse proxy and load balancer that configures itself from your containers.',
  caddy: 'Web server and reverse proxy with automatic HTTPS.',
  cloudflared: 'Cloudflare Tunnel connector: exposes services to the internet without opening ports.',
  tailscale: 'Zero-config mesh VPN that connects your devices securely.',
  vaultwarden: 'Lightweight, self-hosted Bitwarden-compatible password manager.',
  bitwarden: 'Password manager for storing and sharing logins securely.',
  'paperless-ngx': 'Scans, indexes and archives your paper documents into a searchable library.',
  immich: 'Self-hosted photo and video backup, a Google Photos alternative.',
  photoprism: 'AI-powered photo management and browsing.',
  grafana: 'Dashboards and graphs for metrics from your servers and apps.',
  prometheus: 'Metrics collection and monitoring database.',
  influxdb: 'Time-series database for metrics and sensor data.',
  telegraf: 'Agent that collects system and service metrics for InfluxDB and others.',
  loki: 'Log aggregation system that works alongside Grafana.',
  'uptime-kuma': 'Self-hosted uptime monitor with status pages and alerts.',
  netdata: 'Real-time performance and health monitoring for your server.',
  portainer: 'Web UI for managing Docker containers, images and volumes.',
  'portainer-ce': 'Web UI for managing Docker containers, images and volumes.',
  dozzle: 'Real-time Docker container log viewer.',
  watchtower: 'Automatically updates running Docker containers when new images appear.',
  mariadb: 'MySQL-compatible relational database server.',
  mysql: 'Popular relational database server.',
  postgres: 'Advanced open-source relational database server.',
  redis: 'In-memory data store used for caching and queues.',
  mongo: 'Document-oriented NoSQL database.',
  mosquitto: 'MQTT message broker for IoT and smart-home devices.',
  zigbee2mqtt: 'Connects Zigbee devices to MQTT without a vendor hub.',
  'node-red': 'Visual flow-based tool for wiring together devices, APIs and automations.',
  esphome: 'Build and manage firmware for ESP-based smart-home devices.',
  frigate: 'Network video recorder with real-time AI object detection for IP cameras.',
  'code-server': 'Visual Studio Code running in your browser.',
  gitea: 'Lightweight self-hosted Git service.',
  'gitlab-ce': 'Git hosting with issue tracking and CI/CD.',
  jenkins: 'Automation server for building, testing and deploying software.',
  filebrowser: 'Web-based file manager for browsing and sharing files on your server.',
  unmanic: 'Library optimizer that automatically converts and re-encodes your media files.',
  tdarr: 'Distributed transcoding and media-library health checking.',
  handbrake: 'Video transcoder with a web interface.',
  makemkv: 'Rips DVDs and Blu-rays to MKV files.',
  mealie: 'Recipe manager and meal planner.',
  tandoor: 'Recipe manager, meal planner and shopping lists.',
  'calibre-web': 'Web app for browsing, reading and downloading your e-book library.',
  calibre: 'E-book library management and conversion.',
  audiobookshelf: 'Self-hosted audiobook and podcast server.',
  kavita: 'Reading server for comics, manga and books.',
  komga: 'Media server for comics and manga.',
  navidrome: 'Personal music streaming server compatible with Subsonic clients.',
  heimdall: 'Application dashboard and launcher for your web services.',
  organizr: 'Dashboard that brings your web services together in tabs.',
  homer: 'Static, configurable dashboard of links to your services.',
  homepage: 'Customizable application dashboard.',
  'speedtest-tracker': 'Runs scheduled internet speed tests and keeps the history.',
  librespeed: 'Self-hosted network speed test.',
  smokeping: 'Tracks network latency and packet loss over time.',
  'unifi-controller': 'Controller software for managing Ubiquiti UniFi networks.',
  'unifi-network-application': 'Controller software for managing Ubiquiti UniFi networks.',
  'resilio-sync': 'Fast peer-to-peer file synchronization.',
  krusader: 'Twin-panel file manager with a web interface.',
  'binhex-krusader': 'Twin-panel file manager with a web interface.',
  'ubooquity': 'Server for your comics and e-books.',
  'binhex-plex': 'Media server for your movies, TV, music and photos.',
  'binhex-sonarr': 'Finds, downloads and organizes TV episodes automatically.',
  'binhex-radarr': 'Finds, downloads and organizes movies automatically.',
};

function known(image) {
  const k = String(image || '').toLowerCase();
  if (KNOWN[k]) return KNOWN[k];
  const bare = k.replace(/^(binhex|linuxserver|hotio)[-_]/, '');
  return KNOWN[bare] || '';
}

/* ------------------------------------------------------------ public */

// Returns { summary, source, categories } for a container.
function summarize({ labels = {}, id = '', image = '', shortImage = '', templatesDir = '' }) {
  const fromLabel = clean(labels['homepage.summary']);
  const tpls = readTemplates(templatesDir);
  const imageNoTag = String(image).toLowerCase().replace(/@.*$/, '').replace(/:[^:/]*$/, '');
  const tpl = tpls.find((t) => t.name && t.name === String(id).toLowerCase())
    || tpls.find((t) => t.repo && t.repo === imageNoTag);
  const categories = tpl ? tpl.categories : [];
  if (fromLabel) return { summary: fromLabel, source: 'label', categories };
  if (tpl && tpl.overview) return { summary: tpl.overview, source: 'template', categories };
  const oci = clean(labels['org.opencontainers.image.description'] || labels['org.label-schema.description'] || labels['io.hass.description'] || labels.description || labels.summary);
  if (oci) return { summary: oci, source: 'image', categories };
  const k = known(shortImage) || known(id);
  if (k) return { summary: k, source: 'built-in', categories };
  return { summary: '', source: '', categories };
}

/*
 * The Tailscale settings from a container's own Unraid template, or null. Matched by container name only:
 * a Tailscale name belongs to one container, and two containers can share an image.
 */
function tailscaleOf({ id = '', templatesDir = '' }) {
  const tpl = readTemplates(templatesDir).find((t) => t.name && t.name === String(id).toLowerCase());
  return tpl ? tpl.ts : null;
}

module.exports = { summarize, clean, tailscaleOf };
