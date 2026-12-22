'use strict';
/*
 * Every setting in one place.
 *
 * SCHEMA below describes each option once: which group it belongs to, a plain-English label and
 * explanation, its type and its default. The settings page is built from it, the settings file is
 * documented from it, and the server reads its configuration through it. Adding a future option means
 * adding one entry here — nothing else needs to know about it.
 *
 * Where a value comes from:
 *   - TEMPLATE_ONLY settings (below) always come from the container variable, or the default. The page
 *     shows them read-only, because the container needs them before it can read anything else.
 *   - Every other setting, highest priority first:
 *     1. /config/options.json   what was set on the Settings page
 *     2. the container variable  (the Unraid template)
 *     3. the default in SCHEMA
 *
 * On the very first start, every container variable that is actually set is copied into options.json,
 * so the page starts out showing exactly what the template configured. After that the page is in charge:
 * editing the template again will not override something you changed here (clearing the setting on the
 * page hands control back to the variable).
 *
 * Secrets (tokens, passwords) are stored in this file too, with the same 0600 permissions as the other
 * private files in /config, and are never sent to the browser — the page only learns whether one is set.
 * The login password is deliberately not here: it has its own Change password flow and is stored only as
 * a hash in auth.json.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const T = { BOOL: 'bool', TEXT: 'text', SECRET: 'secret', NUMBER: 'number', SELECT: 'select' };

const GROUPS = [
  {
    id: 'page',
    title: 'The page',
    help: 'What the homepage is called and how its links behave.',
    options: [
      { key: 'TITLE', prop: 'title', label: 'Page title', type: T.TEXT, def: 'Server Home', help: 'The heading at the top of the page. You can also change it by clicking the title in Edit mode.' },
      { key: 'HOST_IP', prop: 'hostIp', label: 'Server address for app links', type: T.TEXT, def: '', placeholder: 'leave blank in most cases', help: 'The address app tiles link to, for example 192.168.5.105. Leave it blank and each tile uses whatever address you opened this page with, which is usually what you want — it keeps working over Tailscale, by hostname and by IP.' },
      { key: 'OPEN_IN_NEW_TAB', prop: 'newTab', label: 'Open apps in a new tab', type: T.BOOL, def: true, help: 'Off means apps replace this page in the same tab.' },
      { key: 'SHOW_UNRAID_LINK', prop: 'unraidLink', label: 'Show a tile for the Unraid dashboard', type: T.BOOL, def: true },
      { key: 'CLOCK', prop: 'clock', label: 'Clock beside the title', type: T.SELECT, def: 'digital', choices: [['off', 'Off'], ['digital', 'Digital'], ['analog', 'Analog'], ['both', 'Analog and digital']], help: 'A small clock in the header. It shows the time where the person looking at the page is, from their own device. On a phone only the time is shown.' },
      { key: 'CLOCK_FACE', prop: 'clockFace', label: 'Analog clock face', type: T.SELECT, def: 'ticks', choices: [['ticks', 'Tick marks'], ['numbers', 'Numbers (12, 3, 6, 9)'], ['plain', 'Plain']], help: 'Only used when the clock is analog.' },
      { key: 'CLOCK_24H', prop: 'clock24h', label: 'Clock: 24-hour time', type: T.BOOL, def: false, help: 'Off shows 2:05 PM, on shows 14:05.' },
      { key: 'CLOCK_SECONDS', prop: 'clockSeconds', label: 'Clock: show seconds', type: T.BOOL, def: false, help: 'Adds seconds to the digital time and a second hand to the analog clock.' },
      { key: 'CLOCK_DATE', prop: 'clockDate', label: 'Clock: date', type: T.SELECT, def: 'short', choices: [['short', 'Short (Mon, Oct 19)'], ['long', 'Long (Monday, October 19)'], ['numeric', 'Numbers (10/19/2026)'], ['none', 'No date']], help: 'Written the way the viewer\'s device writes dates, so the order follows their region.' },
      { key: 'ICON_CDN', prop: 'iconCdn', label: 'Icon source', type: T.TEXT, def: 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/{name}.png', advanced: true, help: 'Where tile icons are fetched from when a container has none of its own. {name} is replaced with the image name. Leave blank for no downloaded icons at all (you would then see coloured letters, or icons you upload yourself).' },
      { key: 'READ_ONLY', prop: 'readOnly', label: 'Require signing in before anything can be changed', type: T.BOOL, def: false, help: 'On means the page can be looked at but not changed until you sign in with the password — useful when the page is open to everyone on your network and you do not want it rearranged. Signing in lifts it, including for this setting, so you can always undo it. It does nothing while the login is turned off, since there would be nothing to sign in with.' },
    ],
  },
  {
    id: 'apps',
    title: 'Which apps appear',
    help: 'How containers are found and which of them get a tile.',
    options: [
      { key: 'SHOW_STOPPED', prop: 'showStopped', label: 'Show stopped containers', type: T.BOOL, def: true, help: 'Stopped containers appear dimmed. Off hides them until they are running again.' },
      { key: 'ONLY_WITH_WEBUI', prop: 'onlyWebUI', label: 'Only show containers that have a web page', type: T.BOOL, def: false, help: 'On hides anything with no web interface, such as databases. Off shows them and guesses a link from their published ports.' },
      { key: 'SHOW_SELF', prop: 'showSelf', label: 'Show a tile for this app itself', type: T.BOOL, def: false },
      { key: 'CACHE_SECONDS', prop: 'cacheSeconds', label: 'Seconds between container scans', type: T.NUMBER, def: 5, min: 1, max: 3600, unit: 'seconds', advanced: true, help: 'How fresh the container list is. Lower means the page notices a container starting sooner, at the cost of asking Docker more often.' },
      { key: 'DOCKER_HOST', prop: 'dockerHost', label: 'Docker address', type: T.TEXT, def: 'unix:///var/run/docker.sock', advanced: true, help: 'Where to ask about containers. Leave as-is when the Docker socket is mapped in. Use tcp://docker-socket-proxy:2375 if you run a socket proxy instead (recommended when this page is reachable from the internet).' },
      { key: 'DOCKER_CONTROLS', prop: 'dockerControls', label: 'Start / stop / restart buttons on tiles', type: T.BOOL, def: false, help: 'Adds a power button to each tile, on your home network only. This needs write access to Docker, which is a lot of power — leave it off unless you want it. A socket proxy must allow POST and the start, stop and restart calls.' },
    ],
  },
  {
    id: 'docker',
    title: 'Docker details',
    help: 'What the page shows from Docker besides the apps themselves. All of it is read-only and only on your home network. What appears on the tiles (CPU, memory, network, ports, version) is under Theme → Tiles.',
    options: [
      { key: 'DOCKER_ATTENTION', prop: 'dockerAttention', label: 'Point out problems', type: T.BOOL, def: true, help: 'A line at the top when an app is unhealthy, crashed, ran out of memory or keeps restarting. Nothing is shown when all is well.' },
      { key: 'DOCKER_TOP', prop: 'dockerTop', label: 'Which apps use the most', type: T.BOOL, def: true, help: 'CPU, memory and network per app, in the window that opens from Containers at the top. Measured only while that window is open.' },
      { key: 'DOCKER_ACTIVITY', prop: 'dockerActivity', label: 'Recent activity', type: T.BOOL, def: true, help: 'Which apps started, stopped, crashed or were updated. With a socket proxy this needs EVENTS=1.' },
      { key: 'DOCKER_DISK', prop: 'dockerDisk', label: 'Docker disk space', type: T.BOOL, def: true, help: 'How much images, volumes and build cache take up. Worked out only when you press the button. With a socket proxy this needs SYSTEM=1.' },
      { key: 'DOCKER_DETAILS', prop: 'dockerDetails', label: 'Details for each app', type: T.BOOL, def: true, help: 'Click an app in that window for its image, ports, folders and restarts. Environment variables are never shown.' },
      { key: 'DOCKER_LOGS', prop: 'dockerLogs', label: 'Logs in the details', type: T.BOOL, def: false, help: 'The last 100 lines. Off to begin with, because some apps print passwords or keys in their log.' },
    ],
  },
  {
    id: 'security',
    title: 'Signing in and access',
    help: 'Who can reach the page, who has to sign in, and how long a sign-in lasts.',
    options: [
      { key: 'AUTH', prop: 'authOn', label: 'Use a login at all', type: T.BOOL, def: true, restart: true, help: 'Off removes the login completely, for everyone, including over the internet. Only do that if something else already protects the page.' },
      { key: 'REQUIRE_LOGIN_LAN', label: 'Ask for the login on my home network too', type: T.BOOL, def: false, help: 'Off (the default) means anyone who can reach this page on your network sees it and can change it without signing in. The internet always needs the login whatever this is set to. You can still sign in by hand to change the password or set up an authenticator.' },
      { key: 'SESSION_TIMEOUT_LAN', label: 'Sign-in lasts (home network)', type: T.NUMBER, def: 0, min: 0, max: 525600, unit: 'minutes', help: 'Minutes of not using the page before you have to sign in again on your own network. 0 means never. Counted from the last time you used the page, so a tab you keep using never signs you out.' },
      { key: 'SESSION_TIMEOUT_REMOTE', label: 'Sign-in lasts (from the internet)', type: T.NUMBER, def: 30, min: 0, max: 525600, unit: 'minutes', help: 'The same, for visits that come through a tunnel or proxy. 0 means never, which is not recommended for the internet.' },
      { key: 'MAX_SESSION_DAYS', label: 'Longest a sign-in can live', type: T.NUMBER, def: 7, min: 1, max: 3650, unit: 'days', advanced: true, help: 'An upper limit no matter how much the page is used. It only applies where a timeout above is set to something other than 0.' },
      { key: 'REMOTE_READ_ONLY', label: 'Changes only from my home network', type: T.BOOL, def: true, help: 'On means that over the internet the page can be looked at but not edited: no settings, no themes, no password changes. Strongly recommended if you expose the page.' },
      { key: 'TRUSTED_NETS', label: 'Networks that never need the login', type: T.TEXT, def: '', placeholder: '192.168.1.0/24', restart: true, advanced: true, help: 'Comma-separated addresses or ranges that skip the login even when the home-network login above is on. Never applies to traffic that arrived through a tunnel or proxy.' },
      { key: 'TRUST_PROXY', label: 'Believe the address headers from my proxy', type: T.BOOL, def: true, advanced: true, help: 'On lets a reverse proxy or Cloudflare tunnel on a private address tell this app the real visitor address and country. Turning it off does not make tunnel traffic local: it still counts as coming from the internet, just with an unknown address and country.' },
      { key: 'ALLOWED_HOSTS', label: 'Only answer to these host names', type: T.TEXT, def: '', placeholder: 'home.example.com,192.168.1.10', advanced: true, help: 'Comma-separated. Anything asking for a different host name gets refused. Blank accepts any. Blocks DNS-rebinding tricks.' },
      { key: 'GEO_ALLOW', label: 'Only let these countries in', type: T.TEXT, def: '', placeholder: 'US,CA', help: 'Two-letter country codes, comma-separated. Leave blank to allow all. Needs Cloudflare in front, which is what supplies the country. Your own network is never filtered.' },
      { key: 'GEO_BLOCK', label: 'Refuse these countries', type: T.TEXT, def: '', placeholder: 'CN,RU', help: 'The other way round. Ignored when the allow list above has anything in it.' },
      { key: 'LOGIN_MAX_ATTEMPTS', label: 'Wrong passwords before a lockout', type: T.NUMBER, def: 5, min: 1, max: 100, advanced: true },
      { key: 'LOGIN_WINDOW_MINUTES', label: 'Counted over', type: T.NUMBER, def: 15, min: 1, max: 1440, unit: 'minutes', advanced: true },
      { key: 'LOGIN_LOCKOUT_MINUTES', label: 'A lockout lasts', type: T.NUMBER, def: 15, min: 1, max: 10080, unit: 'minutes', advanced: true, help: 'Each repeat doubles it, up to a day.' },
      { key: 'LOCKOUT_ALLOWS_PASSWORD', label: 'The right password still works during a lockout', type: T.BOOL, def: true, advanced: true, help: 'On means you can still get in with the correct password while an address is locked out, but only one try every 10 seconds, so guessing is no faster. Off is a hard lockout that refuses even the right password until it ends.' },
      { key: 'RATE_LIMIT_PER_MIN', label: 'Requests allowed per address per minute', type: T.NUMBER, def: 600, min: 10, max: 100000, advanced: true },
    ],
  },
  {
    id: 'remote',
    title: 'Reaching apps from the internet',
    help: 'The addresses your apps get from outside, and whether they are checked. If Cloudflare and Nginx Proxy Manager already get traffic to your apps, the main domain is all this page needs here.',
    options: [
      { key: 'REMOTE_DOMAIN', prop: 'remoteDomain', label: 'Main domain', type: T.TEXT, def: '', placeholder: 'example.com', help: 'Every app with a web page then gets https://<container-name>.<domain> as its remote address, so you do not have to fill each one in. If your proxy hosts already exist, use the domain they are under; where a name differs from the container\'s, rename it on the Proxies page or set the tile\'s address in Edit mode.' },
      { key: 'REMOTE_URL_TEMPLATE', prop: 'remoteTemplate', label: 'Pattern for those addresses', type: T.TEXT, def: 'https://{name}.{domain}', advanced: true, help: '{name} is the container name and {domain} is the main domain above.' },
      { key: 'REMOTE_ONLY_PROXIED', prop: 'remoteOnlyProxied', label: 'Internet view: only apps that have a proxy host', type: T.BOOL, def: true, help: 'On means that when Nginx Proxy Manager is set up, an app\'s automatic address (from the main domain) only shows to internet visitors (and in the bookmarks file) if NPM has a proxy host for it, so nobody sees tiles that lead nowhere. An address you typed into a tile yourself always shows. Off shows every app with an address. Has no effect without Nginx Proxy Manager.' },
      { key: 'REMOTE_LAN_LINKS', prop: 'remoteLanLinks', label: 'Internet view: offer home-network links', type: T.BOOL, def: true, help: 'When you are signed in with the password over the internet, adds Home network to the Open apps by row at the top. Home network shows your apps with their LAN addresses, including ones that have no proxy host, for when you opened the internet address but are actually at home. It picks Home network by itself when your public address matches the server\'s. Never shown to anyone not signed in, and it never gives the internet view Edit or Settings.' },
      { key: 'TAILNET_NAME', prop: 'tailnetName', label: 'Tailnet name', type: T.TEXT, def: '', placeholder: 'tail1234.ts.net', help: 'If you use Tailscale: your tailnet\'s name, from the DNS page of the Tailscale admin console. Apps that use Unraid\'s Use Tailscale option or TSDProxy then get their tailnet address by themselves, and Tailnet appears in the Open apps by row at the top.' },
      { key: 'TAILNET_LINKS', prop: 'tailnetLinks', label: 'Offer tailnet links', type: T.BOOL, def: true, help: 'The Tailnet choice in that row. It only shows up when an app has a tailnet address.' },
      { key: 'HOME_INTERNET_LINKS', prop: 'homeInternetLinks', label: 'At home: offer internet links', type: T.BOOL, def: true, help: 'Adds Internet to the Open apps by row on your home network, to try your public addresses or copy one. It only shows up when an app has an internet address, and the page still starts on Home network.' },
      { key: 'UPTIME_CHECKS', prop: 'uptimeChecks', label: 'Check that remote addresses answer', type: T.BOOL, def: true, restart: true, help: 'Puts a small status dot on each tile showing whether its public address really answers — testing the whole path through Cloudflare, the tunnel and your proxy, not just whether the container runs.' },
      { key: 'UPTIME_MINUTES', prop: 'uptimeMinutes', label: 'How often to check', type: T.NUMBER, def: 5, min: 1, max: 1440, unit: 'minutes', restart: true },
    ],
  },
  {
    id: 'alerts',
    title: 'Alerts',
    help: 'Where to send a message when something happens. Fill in a channel, save, then use its Send test button. Which events actually send an alert is chosen separately, in the Security panel in Edit mode.',
    options: [
      { key: 'NOTIFY_SMTP_HOST', label: 'Email: mail server', type: T.TEXT, def: '', placeholder: 'smtp.gmail.com', help: 'For Gmail this is smtp.gmail.com, and the password below must be an app password rather than your normal Google password: https://myaccount.google.com/apppasswords' },
      { key: 'NOTIFY_SMTP_PORT', label: 'Email: port', type: T.NUMBER, def: 587, min: 1, max: 65535, help: '587 for STARTTLS (the usual choice), 465 for TLS, 25 for a plain local relay.' },
      { key: 'NOTIFY_SMTP_USER', label: 'Email: user name', type: T.TEXT, def: '', placeholder: 'you@gmail.com' },
      { key: 'NOTIFY_SMTP_PASSWORD', label: 'Email: password', type: T.SECRET, def: '', help: 'Gmail and most providers with 2-step verification need an app-specific password here: https://myaccount.google.com/apppasswords' },
      { key: 'NOTIFY_EMAIL_TO', label: 'Email: send to', type: T.TEXT, def: '', placeholder: 'me@example.com', test: 'email', help: 'Comma-separated for more than one. Email alerts start working once this and the mail server above are filled in.' },
      { key: 'NOTIFY_EMAIL_FROM', label: 'Email: from address', type: T.TEXT, def: '', advanced: true, help: 'Defaults to the user name above.' },
      { key: 'NOTIFY_SMTP_SECURITY', label: 'Email: encryption', type: T.SELECT, def: '', choices: [['', 'Choose from the port'], ['starttls', 'STARTTLS'], ['tls', 'TLS'], ['none', 'None']], advanced: true },
      { key: 'NOTIFY_SMTP_INSECURE_TLS', label: 'Email: accept a self-signed certificate', type: T.BOOL, def: false, advanced: true },

      { key: 'NOTIFY_NTFY_URL', label: 'ntfy topic address', type: T.TEXT, def: '', placeholder: 'https://ntfy.sh/my-secret-topic', test: 'ntfy', help: 'The full address of an ntfy topic. Anyone who knows the address can read it, so use an unguessable topic name.' },
      { key: 'NOTIFY_NTFY_TOKEN', label: 'ntfy access token', type: T.SECRET, def: '', help: 'Only needed for a protected topic.' },
      { key: 'NOTIFY_GOTIFY_URL', label: 'Gotify server', type: T.TEXT, def: '', placeholder: 'http://192.168.1.10:8070', test: 'gotify', help: 'Needs the app token below as well before it will send anything.' },
      { key: 'NOTIFY_GOTIFY_TOKEN', label: 'Gotify app token', type: T.SECRET, def: '' },
      { key: 'NOTIFY_DISCORD_WEBHOOK', label: 'Discord webhook address', type: T.SECRET, def: '', test: 'discord', help: 'Channel settings, Integrations, Webhooks, then copy the address.' },
      { key: 'NOTIFY_WEBHOOK_URL', label: 'Any webhook address', type: T.SECRET, def: '', test: 'webhook', help: 'Anything that accepts a JSON POST, for Home Assistant or your own script.' },
    ],
  },
  {
    id: 'npm',
    title: 'Nginx Proxy Manager',
    help: 'Optional. Lets this page see, create, rename and remove the proxy hosts for your apps instead of you doing it in NPM by hand, and hide apps without one from the internet view. It works the same whether or not Cloudflare was set up through this page. The hosts themselves are managed on the Proxies page (the Proxies button at the top).',
    options: [
      { key: 'NPM_URL', prop: 'npmUrl', label: 'NPM admin address', type: T.TEXT, def: '', placeholder: 'http://192.168.5.105:7818', help: 'The address you open NPM\'s own admin page on — its port 81 inside the container, usually published as :7818. This is NOT the 80/443 port NPM serves your proxied sites on, and not a domain that goes back through the proxy; those give an "HTTP 405" error.' },
      { key: 'NPM_USER', prop: 'npmUser', label: 'NPM user', type: T.TEXT, def: '', placeholder: 'homepage@example.com', help: 'Make a separate NPM user with only Proxy Hosts: Manage and no two-factor login. Do not reuse your admin account.' },
      { key: 'NPM_PASSWORD', prop: 'npmPassword', label: 'NPM password', type: T.SECRET, def: '' },
      { key: 'NPM_FORWARD_HOST', prop: 'npmForwardHost', label: 'Forward traffic to', type: T.TEXT, def: '', placeholder: 'your Unraid IP', help: 'The address NPM should send traffic to for each app. Blank uses the host from the admin address above.' },
      { key: 'NPM_ACCESS_LIST_ID', prop: 'npmAccessList', label: 'Access list for new hosts', type: T.NUMBER, def: 0, min: 0, max: 100000, advanced: true, help: 'The number of an NPM access list to attach to every host this creates. 0 means none.' },
      { key: 'NPM_AUTO_SYNC', prop: 'npmAutoSync', label: 'Create proxy hosts automatically', type: T.BOOL, def: false, help: 'Off (the default) means nothing is created until you press Create on the Proxies page. On means this page creates them for you, every few minutes. Containers hidden from the homepage, and any set to "no proxy" (which Remove does for you), are never created automatically.' },
      { key: 'NPM_AUTO_SCOPE', prop: 'npmAutoScope', label: 'Automatically create hosts for', type: T.SELECT, def: 'new', choices: [['new', 'Only containers added from now on'], ['all', 'Every app with a web page (also fills in any that are missing)']], help: 'Only new containers is the careful choice: anything already on the server is left for you to decide in the panel. Every app creates a host for each one that does not have one yet, straight away and again whenever one goes missing. Only used while the option above is on.' },
      { key: 'NPM_SYNC_MINUTES', prop: 'npmSyncMinutes', label: 'How often to check', type: T.NUMBER, def: 10, min: 1, max: 1440, unit: 'minutes', help: 'How often automatic creation looks for containers that need a proxy host.' },
      { key: 'NPM_INSECURE_TLS', prop: 'npmInsecure', label: 'Accept a self-signed certificate', type: T.BOOL, def: false, advanced: true, help: 'Only needed if the admin address above is https with its own certificate.' },
    ],
  },
  {
    id: 'cloudflare',
    title: 'Cloudflare',
    help: 'Optional, and not needed if your Cloudflare tunnel already works. Fill this in only to see your tunnel\'s health under Connections (a token with Cloudflare Tunnel: Read is enough), or to let this page add a wildcard DNS record, a tunnel route and an Access login for a new setup.',
    options: [
      { key: 'CLOUDFLARE_API_TOKEN', prop: 'cfToken', label: 'API token', type: T.SECRET, def: '', help: 'For the tunnel-health line only: Account → Cloudflare Tunnel → Read. For the setup helper: Zone → DNS → Edit, Zone → Zone → Read, Account → Cloudflare Tunnel → Edit, and Account → Access: Apps and Policies → Edit if you want it to create an Access login.' },
      { key: 'CLOUDFLARE_ACCOUNT_ID', prop: 'cfAccount', label: 'Account ID', type: T.TEXT, def: '', help: 'On the right of your Cloudflare dashboard home page.' },
      { key: 'CLOUDFLARE_TUNNEL_ID', prop: 'cfTunnel', label: 'Tunnel ID', type: T.TEXT, def: '', help: 'Zero Trust, Networks, Tunnels — the long id of the tunnel that reaches this server.' },
      { key: 'CLOUDFLARE_ZONE_ID', prop: 'cfZone', label: 'Zone ID', type: T.TEXT, def: '', advanced: true, help: 'Setup helper only. Normally left blank: it is looked up from your main domain.' },
      { key: 'CLOUDFLARE_SERVICE', prop: 'cfService', label: 'Tunnel sends traffic to', type: T.TEXT, def: '', placeholder: 'http://192.168.5.105:8080', advanced: true, help: 'Setup helper only. Where the tunnel route it adds points, usually your proxy\'s plain HTTP port. Blank uses your server address on port 8080.' },
      { key: 'CLOUDFLARE_ACCESS_EMAILS', prop: 'cfAccessEmails', label: 'Access login allows these emails', type: T.TEXT, def: '', advanced: true, help: 'Setup helper only. Comma-separated. Fill this in and the Cloudflare panel can also create an Access application so your apps ask for a Cloudflare login before anyone reaches them. Blank skips Access.' },
    ],
  },
  {
    id: 'history',
    title: 'Visitor history',
    help: 'The record behind the Visitors page, kept as plain files in /config/analytics.',
    options: [
      { key: 'ANALYTICS', prop: 'analytics', label: 'Keep a visitor and security history', type: T.BOOL, def: true, restart: true, help: 'Records page loads, apps opened, sign-ins, blocked requests, scans and per-app availability. Off records nothing and creates no files.' },
      { key: 'ANALYTICS_IP_MODE', prop: 'analyticsIpMode', label: 'Visitor addresses', type: T.SELECT, def: 'full', restart: true, choices: [['full', 'Record them in full'], ['masked', 'Hide the last part'], ['none', 'Do not record addresses']], help: 'Full is what you want for spotting an attacker on your own server. Masked turns 203.0.113.77 into 203.0.113.0.' },
      { key: 'ANALYTICS_RAW_DAYS', prop: 'analyticsRawDays', label: 'Keep full detail for', type: T.NUMBER, def: 30, min: 1, max: 3650, unit: 'days', restart: true, help: 'The event-by-event log. Older day files are deleted.' },
      { key: 'ANALYTICS_DAYS', prop: 'analyticsDays', label: 'Keep daily totals for', type: T.NUMBER, def: 365, min: 1, max: 3650, unit: 'days', restart: true, help: 'A few hundred bytes a day, so a year costs well under a megabyte.' },
    ],
  },
  {
    id: 'system',
    title: 'Server information',
    help: 'The strip of server figures at the top of the page, and the folders it reads them from.',
    options: [
      { key: 'SHOW_STATS', prop: 'showStats', label: 'Show the server stats strip', type: T.BOOL, def: true, help: 'CPU, memory, load, temperature, uptime and disk usage. Never shown over the internet.' },
      { key: 'STATS_DISKS', prop: 'statsDisks', label: 'Disks to show', type: T.TEXT, def: '', placeholder: 'Array=/mnt/user,Cache=/mnt/cache', restart: true, advanced: true, help: 'Name=path pairs, comma-separated. The folders have to be mapped into this container. Blank uses the array and cache if they are mapped.' },
      { key: 'UPDATE_STATUS_FILE', prop: 'updateFile', label: 'Unraid update-check file', type: T.TEXT, def: '/unraid-update-status.json', restart: true, advanced: true, help: 'Where Unraid\'s own update check is mapped in. That is what the ↑ badges read.' },
      { key: 'TEMPLATES_DIR', prop: 'templatesDir', label: 'Unraid templates folder', type: T.TEXT, def: '/templates', restart: true, advanced: true, help: 'Mapped read-only, this is where the hover summaries come from — each app\'s Overview text from its own Unraid template.' },
    ],
  },
];

const BY_KEY = new Map();
for (const g of GROUPS) for (const o of g.options) BY_KEY.set(o.key, { ...o, group: g.id });

// Set by the container only; never offered on the page.
const FIXED = new Set(['PORT', 'CONFIG_DIR', 'PASSWORD', 'CLOUDFLARE_API_BASE', 'NOTIFY_EVENTS']);

// Set in the Unraid template and never on the page: how this container is wired to Docker, to a reverse
// proxy and to the folders mapped into it. Changing one means editing the template and restarting.
const TEMPLATE_ONLY = new Set(['DOCKER_HOST', 'TRUST_PROXY', 'STATS_DISKS', 'UPDATE_STATUS_FILE', 'TEMPLATES_DIR']);

const isSetInEnv = (k) => process.env[k] !== undefined && process.env[k] !== '';

function coerce(opt, v) {
  if (v === null || v === undefined) return null;
  if (opt.type === T.BOOL) {
    if (typeof v === 'boolean') return v;
    return /^(1|true|yes|on)$/i.test(String(v).trim());
  }
  if (opt.type === T.NUMBER) {
    const n = Number(String(v).trim());
    if (!Number.isFinite(n)) return null;
    const lo = opt.min === undefined ? -Infinity : opt.min;
    const hi = opt.max === undefined ? Infinity : opt.max;
    return Math.min(hi, Math.max(lo, Math.round(n)));
  }
  if (opt.type === T.SELECT) {
    const s = String(v).trim().toLowerCase();
    return opt.choices.some(([val]) => val === s) ? s : null;
  }
  return String(v);
}

module.exports = function createOptions({ configDir }) {
  const file = path.join(configDir, 'options.json');
  let values = {};        // what the page has set
  let seeded = false;     // did options.json exist at start?
  let writing = Promise.resolve();
  const dirty = new Set(); // keys changed since start that need a restart to take effect

  function readFile() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && typeof j === 'object' && j.options && typeof j.options === 'object') return j.options;
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[options] could not read ${file} (${e.message}); using the container's variables`);
    }
    return null;
  }

  const save = () => {
    writing = writing.then(async () => {
      await fsp.mkdir(configDir, { recursive: true });
      const tmp = `${file}.tmp`;
      await fsp.writeFile(tmp, `${JSON.stringify({ version: 1, updated: new Date().toISOString(), options: values }, null, 2)}\n`, { mode: 0o600 });
      await fsp.rename(tmp, file);
      try { await fsp.chmod(file, 0o600); } catch { /* best effort */ }
    }).catch((e) => console.error(`[options] could not save: ${e.message}`));
    return writing;
  };

  function load() {
    const existing = readFile();
    if (existing) {
      seeded = true;
      for (const [k, v] of Object.entries(existing)) {
        const o = BY_KEY.get(k);
        if (!o || TEMPLATE_ONLY.has(k)) continue; // eslint-disable-line no-continue
        const c = coerce(o, v);
        if (c !== null) values[k] = c;
      }
      return;
    }
    // First start: take everything the container template actually set, so the Settings page opens
    // showing the configuration you already have rather than a page of defaults.
    for (const [k, o] of BY_KEY) {
      if (TEMPLATE_ONLY.has(k) || !isSetInEnv(k)) continue; // eslint-disable-line no-continue
      const c = coerce(o, process.env[k]);
      if (c !== null) values[k] = c;
    }
    const n = Object.keys(values).length;
    console.log(`[options] first start: ${n} setting${n === 1 ? '' : 's'} from the container copied into ${file}; the Settings page is in charge from now on`);
    save();
  }

  // The value in force: what the page set, else the container variable, else the built-in default.
  function get(key) {
    const o = BY_KEY.get(key);
    if (!o) return undefined;
    if (!TEMPLATE_ONLY.has(key) && Object.prototype.hasOwnProperty.call(values, key)) return values[key];
    if (isSetInEnv(key)) { const c = coerce(o, process.env[key]); if (c !== null) return c; }
    return o.def;
  }
  const source = (key) => {
    if (!TEMPLATE_ONLY.has(key) && Object.prototype.hasOwnProperty.call(values, key)) return 'page';
    return isSetInEnv(key) ? 'container' : 'default';
  };

  const str = (key) => String(get(key) === undefined || get(key) === null ? '' : get(key));
  const bool = (key) => get(key) === true;
  const num = (key) => { const v = Number(get(key)); return Number.isFinite(v) ? v : 0; };

  /*
   * Apply changes from the page. `patch` maps key -> value; null means "forget what the page set and go
   * back to the container variable". A secret left out (undefined) keeps whatever is stored.
   * Returns which keys changed and which of those only take effect after a restart.
   */
  function set(patch) {
    const changed = [];
    const errors = [];
    for (const [k, raw] of Object.entries(patch || {})) {
      const o = BY_KEY.get(k);
      if (TEMPLATE_ONLY.has(k)) { errors.push(`${o.label} is set in the Unraid template. Change it there and restart the container.`); continue; } // eslint-disable-line no-continue
      if (!o || FIXED.has(k)) { errors.push(`${k} is not a setting that can be changed here`); continue; } // eslint-disable-line no-continue
      if (raw === undefined) continue; // eslint-disable-line no-continue
      const before = get(k);
      if (raw === null) {
        if (!Object.prototype.hasOwnProperty.call(values, k)) continue; // eslint-disable-line no-continue
        delete values[k];
      } else {
        const c = coerce(o, raw);
        if (c === null) { errors.push(`${o.label}: ${raw} is not a valid value`); continue; } // eslint-disable-line no-continue
        if (c === values[k]) continue; // eslint-disable-line no-continue
        values[k] = c;
      }
      if (get(k) !== before) { changed.push(k); if (o.restart) dirty.add(k); }
    }
    if (errors.length) { const e = new Error(errors[0]); e.status = 400; throw e; }
    if (changed.length) save();
    return { changed, needsRestart: changed.filter((k) => BY_KEY.get(k).restart) };
  }

  // Everything the Settings page needs: the groups, with each option's current value and where it came
  // from. Secrets never leave the server — the page is only told whether one is set.
  function describe() {
    return {
      file,
      seededFromTemplate: !seeded,
      restartNeeded: [...dirty],
      groups: GROUPS.map((g) => ({
        id: g.id,
        title: g.title,
        help: g.help || '',
        options: g.options.map((o) => {
          const secret = o.type === T.SECRET;
          return {
            key: o.key,
            label: o.label,
            help: o.help || '',
            type: o.type,
            unit: o.unit || '',
            placeholder: o.placeholder || '',
            choices: o.choices || null,
            min: o.min === undefined ? null : o.min,
            max: o.max === undefined ? null : o.max,
            advanced: !!o.advanced,
            restart: !!o.restart,
            test: o.test || null,
            secret,
            isSet: secret ? String(get(o.key) || '') !== '' : undefined,
            value: secret ? null : get(o.key),
            def: secret ? null : o.def,
            source: source(o.key),
            locked: TEMPLATE_ONLY.has(o.key),
          };
        }),
      })),
    };
  }

  return { load, get, set, str, bool, num, source, describe, save, GROUPS, BY_KEY, file };
};
module.exports.GROUPS = GROUPS;
module.exports.BY_KEY = BY_KEY;
module.exports.TYPES = T;
