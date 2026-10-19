'use strict';
/*
 * Settings file: /config/server-home.env
 *
 * Any option that is a container variable can optionally be set here instead, one KEY=value per line, so the
 * Unraid template doesn't need editing (and nothing is lost when the template changes). Values in this file win
 * over container variables of the same name. Changes take effect after restarting the container.
 *
 * This is optional and advanced, and it is no longer the easy way: the Settings page on the homepage can
 * change every one of these without editing a file, and what it saves wins over this file. Keep using this
 * if you prefer configuration as a file. Nothing creates it; if it exists it is read at start, before the
 * Settings page's own values are applied on top.
 */
const fs = require('fs');
const path = require('path');

// [KEY, example value, description]. A blank section title starts a group.
const OPTIONS = [
  ['# General'],
  ['TITLE', 'Server Home', 'Heading shown at the top of the page'],
  ['HOST_IP', '192.168.1.10', 'IP or hostname used in app links (blank = whatever address you opened the page with)'],
  ['SHOW_STOPPED', 'true', 'Show stopped containers (dimmed)'],
  ['ONLY_WITH_WEBUI', 'false', 'true = hide containers that have no WebUI'],
  ['SHOW_UNRAID_LINK', 'true', 'Tile for the Unraid dashboard'],
  ['SHOW_SELF', 'false', "Show this container's own tile"],
  ['OPEN_IN_NEW_TAB', 'true', 'Open apps in a new browser tab'],
  ['READ_ONLY', 'false', 'true = hide the Edit button and block all changes'],
  ['ICON_CDN', '', 'Icon source pattern; {name} is replaced by the image name (blank = built-in default)'],
  ['CACHE_SECONDS', '5', 'Minimum time between Docker scans'],
  ['SHOW_STATS', 'true', 'CPU / memory / disk strip at the top'],
  ['STATS_DISKS', 'Array=/mnt/user,Cache=/mnt/cache', 'Folders to show disk usage for (they must be mapped into the container)'],
  ['UPDATE_STATUS_FILE', '/unraid-update-status.json', "Where Unraid's update-check file is mapped"],
  ['DOCKER_HOST', 'unix:///var/run/docker.sock', 'Docker address (or tcp://socket-proxy:2375)'],
  ['ANALYTICS', 'true', 'Keep visitor and security history in /config/analytics (shown in the Visitors panel)'],
  ['ANALYTICS_DAYS', '365', 'How long the small per-day totals are kept'],
  ['ANALYTICS_RAW_DAYS', '30', 'How long the full per-event log is kept'],
  ['ANALYTICS_IP_MODE', 'full', 'full, masked (hide the last part of each address) or none'],
  ['# Login and security'],
  ['AUTH', 'on', 'off = no login (only if something else already protects the page)'],
  ['PASSWORD', '', 'Login password, 12+ characters (blank = one is generated and printed once in the log)'],
  ['REMOTE_READ_ONLY', 'true', 'true = editing only from your home network, not through a tunnel / proxy'],
  ['GEO_ALLOW', '', 'Only these 2-letter country codes may reach the page from the internet, e.g. US,CA (needs Cloudflare)'],
  ['GEO_BLOCK', '', 'Country codes to refuse, e.g. CN,RU (ignored if GEO_ALLOW is set)'],
  ['ALLOWED_HOSTS', '', 'Host names the page may be opened by, e.g. home.example.com,192.168.1.10'],
  ['TRUSTED_NETS', '', 'LAN ranges that skip the login, e.g. 192.168.1.0/24 (never applies to tunnel traffic)'],
  ['TRUST_PROXY', 'true', 'Believe CF-Connecting-IP / X-Forwarded-* from private addresses'],
  ['REQUIRE_LOGIN_LAN', 'false', 'false (default) = no login needed on your home network; the internet always needs one'],
  ['SESSION_TIMEOUT_LAN', '0', 'Minutes of inactivity before a sign-in on your network expires; 0 = never'],
  ['SESSION_TIMEOUT_REMOTE', '30', 'Minutes of inactivity before a sign-in from the internet expires; 0 = never'],
  ['MAX_SESSION_DAYS', '7', 'Longest a session can last when a timeout is set (ignored when the timeout is 0)'],
  ['LOGIN_MAX_ATTEMPTS', '5', 'Wrong passwords before an address is locked out'],
  ['LOGIN_WINDOW_MINUTES', '15', 'Window those attempts are counted in'],
  ['LOGIN_LOCKOUT_MINUTES', '15', 'How long a lockout lasts'],
  ['LOCKOUT_ALLOWS_PASSWORD', 'true', 'false = a locked-out address cannot sign in at all until the lockout ends'],
  ['RATE_LIMIT_PER_MIN', '600', 'Requests per address per minute'],
  ['# Remote access'],
  ['REMOTE_DOMAIN', 'example.com', 'Main domain; each app gets https://<container-name>.<domain> as its Remote URL'],
  ['REMOTE_URL_TEMPLATE', 'https://{name}.{domain}', 'Pattern for those automatic Remote URLs'],
  ['UPTIME_CHECKS', 'true', 'Check that each Remote URL answers and show a status dot'],
  ['UPTIME_MINUTES', '5', 'How often'],
  ['# Alerts (set any of these; choose which events alert you on the page, Edit mode > Security)'],
  ['NOTIFY_NTFY_URL', 'https://ntfy.sh/my-secret-topic', 'ntfy topic address'],
  ['NOTIFY_NTFY_TOKEN', '', 'ntfy access token (optional)'],
  ['NOTIFY_GOTIFY_URL', 'http://192.168.1.10:8070', 'Gotify server'],
  ['NOTIFY_GOTIFY_TOKEN', '', 'Gotify app token'],
  ['NOTIFY_DISCORD_WEBHOOK', '', 'Discord webhook address'],
  ['NOTIFY_WEBHOOK_URL', '', 'Any address that accepts a JSON POST'],
  ['NOTIFY_SMTP_HOST', 'smtp.gmail.com', 'Mail server for email alerts'],
  ['NOTIFY_SMTP_PORT', '587', '587 = STARTTLS (default), 465 = TLS, 25 = plain relay'],
  ['NOTIFY_SMTP_SECURITY', 'starttls', 'starttls, tls or none (default depends on the port)'],
  ['NOTIFY_SMTP_USER', '', 'SMTP login, usually your email address'],
  ['NOTIFY_SMTP_PASSWORD', '', 'SMTP password. Gmail needs an app password: https://myaccount.google.com/apppasswords'],
  ['NOTIFY_SMTP_INSECURE_TLS', 'false', 'true = accept a self-signed mail server certificate'],
  ['NOTIFY_EMAIL_FROM', '', 'Sender address (default: the SMTP user)'],
  ['NOTIFY_EMAIL_TO', 'me@example.com', 'Who gets email alerts; comma-separated'],
  ['NOTIFY_EVENTS', '', 'Starting selection of events that alert (comma-separated ids); normally chosen on the page'],
  ['# Nginx Proxy Manager'],
  ['NPM_URL', 'http://192.168.1.10:7818', "NPM ADMIN address (its port 81, usually :7818) - not the 80/443 port it proxies sites on"],
  ['NPM_USER', '', 'NPM user (email) that can manage Proxy Hosts, without two-factor'],
  ['NPM_PASSWORD', '', "That user's password"],
  ['NPM_FORWARD_HOST', '', 'Address NPM should forward to (default: the host in NPM_URL)'],
  ['NPM_ACCESS_LIST_ID', '0', 'NPM access list to put on created hosts'],
  ['NPM_AUTO_SYNC', 'false', 'true = add proxy hosts for new apps automatically (create-only)'],
  ['NPM_SYNC_MINUTES', '10', 'How often that runs'],
  ['NPM_INSECURE_TLS', 'false', 'true = accept a self-signed certificate on an https NPM_URL'],
  ['# Cloudflare setup helper'],
  ['CLOUDFLARE_API_TOKEN', '', 'API token (Zone DNS edit, Account Tunnel edit, optionally Access edit)'],
  ['CLOUDFLARE_ACCOUNT_ID', '', 'Your account ID'],
  ['CLOUDFLARE_TUNNEL_ID', '', 'Your tunnel ID'],
  ['CLOUDFLARE_ZONE_ID', '', 'Zone ID (looked up from the domain if blank)'],
  ['CLOUDFLARE_SERVICE', 'http://192.168.1.10:8080', "Where the tunnel sends traffic (default: http://<server>:8080, NPM's http port)"],
  ['CLOUDFLARE_ACCESS_EMAILS', '', 'Emails allowed through a Cloudflare Access login for the wildcard (blank = no Access)'],
];
// Not settable from the file: the file's own location and the port inside the container.
const FIXED = new Set(['CONFIG_DIR', 'PORT']);
// Accept anything the settings schema knows about, so an option added there needs no change here.
const KEYS = new Set([
  ...OPTIONS.filter((o) => o.length > 1).map((o) => o[0]),
  ...require('./options').BY_KEY.keys(),
  'TEMPLATES_DIR', 'CLOUDFLARE_API_BASE', 'PASSWORD',
]);

function parse(text) {
  const vals = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, ''); // trailing comment on an unquoted value
    vals[m[1]] = v;
  }
  return vals;
}

// Call once, first thing. Advanced and optional: if /config/server-home.env exists it is read (nothing is ever created).
function load(dir) {
  const file = path.join(dir, 'server-home.env');
  const info = { file, loaded: [], ignored: [] };
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return info; }
  for (const [k, v] of Object.entries(parse(text))) {
    if (FIXED.has(k) || !KEYS.has(k)) { info.ignored.push(k); continue; }
    if (v === '') continue;
    process.env[k] = v;
    info.loaded.push(k);
  }
  return info;
}

module.exports = { load, parse, OPTIONS };
