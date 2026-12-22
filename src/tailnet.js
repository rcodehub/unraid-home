'use strict';
/*
 * An app's address on your tailnet (Tailscale), worked out from its container's labels:
 *   - Unraid's own "Use Tailscale" writes net.unraid.docker.tailscale.hostname and .webui, with placeholders for
 *     what it only knows while running: https://[hostname][magicdns]/path, or http://[noserve]:[PORT:80]/path
 *     when Serve is off.
 *   - TSDProxy (tsdproxy.enable=true) makes a machine named tsdproxy.name, or after the container, and serves
 *     https on 443 unless tsdproxy.port.* says otherwise.
 *   - homepage.tailnet-url gives the whole address.
 * No label holds the tailnet's own name (tail1234.ts.net), so that is a setting. Nothing here talks to Tailscale.
 */
const net = require('net');

const TAILSCALE = new net.BlockList();
TAILSCALE.addSubnet('100.64.0.0', 10, 'ipv4');
TAILSCALE.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');
const fromTailnet = (ip) => { const f = net.isIP(ip || ''); return !!f && TAILSCALE.check(ip, f === 6 ? 'ipv6' : 'ipv4'); };

// Whatever was pasted ("https://plex.tail1234.ts.net/web", ".tail1234.ts.net") -> "tail1234.ts.net", or ''.
function cleanTailnet(v) {
  let s = String(v || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/:?#].*$/, '').replace(/^\.+|\.+$/g, '');
  if (s.endsWith('.ts.net')) s = s.split('.').slice(-3).join('.');
  return s.length <= 200 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s !== 'ts.net' ? s : '';
}

// Tailscale turns a machine's name into a DNS label the same way.
const machine = (v) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);

// Labels -> what is known without the tailnet's name: { via, host, url with [ts] for the machine's full name }.
function fromLabels(L, containerName) {
  const own = String(L['homepage.tailnet-url'] || '').trim();
  if (/^https?:\/\//i.test(own)) return { via: 'label', host: '', url: own };
  const host = machine(L['net.unraid.docker.tailscale.hostname']);
  if (host) {
    const url = String(L['net.unraid.docker.tailscale.webui'] || 'https://[hostname][magicdns]/').trim()
      .replace(/\[hostname\]\[magicdns\]|\[noserve\]|\[hostname\]/gi, '[ts]')
      .replace(/\[PORT:(\d+)\]/gi, '$1'); // the container is the machine, so its own port, not the published one
    if (/^https?:\/\//i.test(url) && !/\[(?!ts\])/i.test(url)) return { via: 'unraid', host, url };
  }
  if (/^(1|true|yes|on)$/i.test(L['tsdproxy.enable'] || '')) {
    const name = machine(L['tsdproxy.name'] || containerName);
    const ports = Object.keys(L).filter((k) => /^tsdproxy\.port\./i.test(k)).sort()
      .map((k) => /^\s*(\d+)\/(https?)\b/i.exec(L[k])).filter(Boolean).map((m) => ({ port: Number(m[1]), scheme: m[2].toLowerCase() }));
    const p = ports.find((x) => x.scheme === 'https' && x.port === 443) || ports.find((x) => x.scheme === 'https') || ports[0] || { port: 443, scheme: 'https' };
    const usual = p.port === (p.scheme === 'https' ? 443 : 80);
    if (name) return { via: 'tsdproxy', host: name, url: `${p.scheme}://[ts]${usual ? '' : `:${p.port}`}/` };
  }
  return null;
}

// The address to open, or '' while the tailnet's name isn't known.
function urlOf(found, tailnet) {
  if (!found) return '';
  if (!found.url.includes('[ts]')) return found.url;
  return tailnet ? found.url.replaceAll('[ts]', `${found.host}.${tailnet}`) : '';
}

module.exports = { fromTailnet, cleanTailnet, fromLabels, urlOf };
