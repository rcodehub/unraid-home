# Settings

## The Settings page

Everything the container can be configured with is also editable on the page: click **Settings** in the header (home network only). Options are grouped — the page, which apps appear, signing in and access, reaching apps from the internet, alerts, Nginx Proxy Manager, Cloudflare, visitor history, server information — and every one has a plain-English label and an explanation of what it does. Rarely-needed options are behind **Show advanced settings** in each group.

**Where a setting comes from**, highest priority first:

1. What you set on the Settings page — kept in `/config/options.json`
2. The container variable from the Unraid template
3. The built-in default

The exceptions are the few settings marked *Unraid template only* (the Docker address `DOCKER_HOST`, `TRUST_PROXY`, and the mapped folders `STATS_DISKS`, `UPDATE_STATUS_FILE`, `TEMPLATES_DIR`). They always come from the template, so the Settings page shows them read-only. The container needs them before it can read anything else, and changing one means editing the template and restarting.

**On the very first start** every variable your template actually sets is copied into `options.json`, so an existing install keeps the configuration it already has. The current template sets only the few template-only settings, so a new install starts with defaults and is configured on the page. From then on the page is in charge: editing the template again will not override something you changed on the page. **Reset** next to any setting forgets the page's value and hands that one setting back to the variable (or the default). A setting still coming from the template is marked *from the container*.

**Taking effect.** Most settings apply on the next request — change the title, the country filter or a Cloudflare token and it is live. A few are read once when the container starts: those are marked *needs a restart* and listed in a notice at the top after you save them.

**Secrets** (tokens, webhook addresses, the NPM and SMTP passwords) are stored in `options.json` with the same 0600 permissions as the other private files in `/config`, and are never sent to the browser — the page is only told whether one is set, and you can replace or clear it. The **login password is deliberately not there**: change it with the *Change password* button under **Signing in and access**; it is only ever stored as a hash.

`options.json` is not part of Export settings, so a settings backup never contains your tokens.

## Every setting

Almost every option is set on the **Settings page** (above), which is where to change them. The Unraid template now lists only the few values the container needs before it can start: `DOCKER_HOST`, `TRUST_PROXY`, `PASSWORD`, and the mapped folders. Every other variable below still works if your container already has it, and the page's own value wins over it.

| Variable | Default | What it does |
|---|---|---|
| **General** | | |
| `TITLE` | `Server Home` | Page heading (also editable in Edit mode) |
| `TAILNET_NAME` | *(blank)* | Your tailnet's name (`tail1234.ts.net`), for links to apps on Tailscale. See [Tailnet links](internet-access.md#tailscale-tailnet-links) |
| `TAILNET_LINKS` | `true` | Offer the Tailnet choice when an app has a tailnet address |
| `HOST_IP` | *(blank)* | Address used in app links. Blank = the address you opened the page with (works for IP, hostname or Tailscale name) |
| `SHOW_STOPPED` | `true` | Show stopped containers (dimmed) |
| `ONLY_WITH_WEBUI` | `false` | Hide containers with no web UI instead of guessing a port |
| `SHOW_UNRAID_LINK` | `true` | Tile for the Unraid dashboard |
| `CLOCK` | `digital` | Clock beside the title: `off`, `digital`, `analog` or `both`. Shows the viewer's own time |
| `CLOCK_FACE` | `ticks` | Analog face: `ticks`, `numbers` (12, 3, 6, 9) or `plain` |
| `CLOCK_24H` | `false` | 24-hour time |
| `CLOCK_SECONDS` | `false` | Seconds in the digital time, and a second hand on the analog clock |
| `CLOCK_DATE` | `short` | Date under the time: `short`, `long`, `numeric` or `none` |
| `SHOW_SELF` | `false` | Show this container's own tile |
| `OPEN_IN_NEW_TAB` | `true` | Open apps in a new tab |
| `READ_ONLY` | `false` | Require signing in before anything can be changed. Signing in lifts it, so it can always be undone; it does nothing while `AUTH` is off |
| `DOCKER_HOST` | `unix:///var/run/docker.sock` | Docker address, or `tcp://socket-proxy:2375` |
| `DOCKER_ATTENTION` / `DOCKER_TOP` / `DOCKER_ACTIVITY` / `DOCKER_DISK` / `DOCKER_DETAILS` | `true` | Parts of the Containers window: problems, busiest apps, recent activity, disk space, details per app (LAN only, read-only) |
| `DOCKER_LOGS` | `false` | Adds the last 100 log lines to an app's details. Some apps print passwords in their log |
| `DOCKER_CONTROLS` | `false` | `true` = start / stop / restart buttons on tiles (LAN only; needs Docker write access) |
| `ICON_CDN` | dashboard-icons | Icon source; `{name}` = image name; blank disables |
| `CACHE_SECONDS` | `5` | Minimum time between Docker scans |
| `SHOW_STATS` / `STATS_DISKS` | `true` / auto | Stats strip; disks as `Array=/mnt/user,Cache=/mnt/cache` (folders must be mapped) |
| `UPDATE_STATUS_FILE` | `/unraid-update-status.json` | Where Unraid's update-check file is mapped |
| **Login and security** | | |
| `PASSWORD` | *(generated)* | Login password, 12+ characters (then it can't be changed from the page) |
| `AUTH` | `on` | `off` disables the login |
| `REMOTE_READ_ONLY` | `true` | Editing only from the LAN, not through a tunnel/proxy |
| `TRUSTED_NETS` | *(blank)* | LAN ranges that skip the login even when `REQUIRE_LOGIN_LAN=true`, e.g. `192.168.1.0/24` |
| `GEO_ALLOW` / `GEO_BLOCK` | *(blank)* | Country codes, comma-separated (needs Cloudflare) |
| `ALLOWED_HOSTS` | *(blank)* | Host names the page may be opened by |
| `TRUST_PROXY` | `true` | Believe `CF-Connecting-IP` / `X-Forwarded-*` from private addresses. Turning it **off** doesn't make proxied traffic local: it still counts as remote, but with an unknown address and country (so `GEO_ALLOW` refuses it). Leave it on if you use a tunnel or proxy |
| `REQUIRE_LOGIN_LAN` | `false` | `true` = your home network must sign in too (the internet always must). Also set on the page |
| `SESSION_TIMEOUT_LAN` | `0` | Minutes idle before a sign-in from your network expires; `0` = never. Also set on the page |
| `SESSION_TIMEOUT_REMOTE` | `30` | Minutes idle before a sign-in from the internet expires; `0` = never. Also set on the page |
| `MAX_SESSION_DAYS` | `7` | Longest a session with a timeout can live; ignored when that timeout is `0` |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_MINUTES` / `LOGIN_LOCKOUT_MINUTES` | `5` / `15` / `15` | Brute-force limits |
| `LOCKOUT_ALLOWS_PASSWORD` | `true` | `false` = a locked-out address can't sign in at all until it ends |
| `RATE_LIMIT_PER_MIN` | `600` | Requests per address per minute |
| **Remote access** | | |
| `REMOTE_DOMAIN` | *(blank)* | Main domain; apps get a Remote URL from it (also editable in Edit mode) |
| `REMOTE_URL_TEMPLATE` | `https://{name}.{domain}` | Pattern for those automatic Remote URLs |
| `REMOTE_ONLY_PROXIED` | `true` | With NPM set up, an automatic address only shows on the remote view (and in the bookmarks file) when NPM has a proxy host for it |
| `REMOTE_LAN_LINKS` | `true` | Signed in over the internet: offer Home network under **Open apps by** |
| `HOME_INTERNET_LINKS` | `true` | At home: offer Internet under **Open apps by**, when an app has an internet address |
| `UPTIME_CHECKS` / `UPTIME_MINUTES` | `true` / `5` | Check Remote URLs and show status dots |
| **Visitor history** | | |
| `ANALYTICS` | `true` | Keep the visitor/security history in `/config/analytics` |
| `ANALYTICS_DAYS` | `365` | How long the small per-day totals are kept |
| `ANALYTICS_RAW_DAYS` | `30` | How long the full event-by-event log is kept |
| `ANALYTICS_IP_MODE` | `full` | `full`, `masked` (hide the last part) or `none` |
| **Alerts** (events are chosen on the page) | | |
| `NOTIFY_NTFY_URL` / `NOTIFY_NTFY_TOKEN` | *(blank)* | ntfy topic address (+ optional token) |
| `NOTIFY_GOTIFY_URL` / `NOTIFY_GOTIFY_TOKEN` | *(blank)* | Gotify server and app token |
| `NOTIFY_DISCORD_WEBHOOK` | *(blank)* | Discord webhook address |
| `NOTIFY_WEBHOOK_URL` | *(blank)* | Any address that takes a JSON POST |
| `NOTIFY_SMTP_HOST` / `NOTIFY_SMTP_PORT` / `NOTIFY_SMTP_SECURITY` | *(blank)* / `587` / auto | Email server, port, `starttls` / `tls` / `none` |
| `NOTIFY_SMTP_USER` / `NOTIFY_SMTP_PASSWORD` | *(blank)* | SMTP login. Gmail needs an [app password](https://myaccount.google.com/apppasswords), not your normal one |
| `NOTIFY_SMTP_INSECURE_TLS` | `false` | Accept a self-signed mail server certificate |
| `NOTIFY_EMAIL_FROM` / `NOTIFY_EMAIL_TO` | *(user)* / *(blank)* | Sender and recipients (comma-separated) |
| `NOTIFY_EVENTS` | *(defaults)* | Starting selection of alert event ids |
| **Nginx Proxy Manager** | | |
| `NPM_URL` / `NPM_USER` / `NPM_PASSWORD` | *(blank)* | NPM **admin** address (its port 81, usually `:7818`, **not** the 80/443 proxy port) and a Proxy-Hosts-only user |
| `NPM_FORWARD_HOST` | host of `NPM_URL` | Address NPM forwards to (your Unraid IP) |
| `NPM_ACCESS_LIST_ID` | `0` | NPM access list for created hosts |
| `NPM_AUTO_SYNC` / `NPM_SYNC_MINUTES` | `false` / `10` | Create proxy hosts automatically, checking every so many minutes |
| `NPM_AUTO_SCOPE` | `new` | What automatic creation covers: `new` (only containers added after it's turned on) or `all` (every app with a web page, filling in missing ones) |
| `NPM_INSECURE_TLS` | `false` | Accept a self-signed certificate on an https `NPM_URL` |
| **Cloudflare** (optional, not needed if your tunnel already works) | | |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_TUNNEL_ID` | *(blank)* | Enables the Cloudflare helper and the tunnel-health line under Connections (for health only, a token with *Cloudflare Tunnel: Read* is enough) |
| `CLOUDFLARE_ZONE_ID` | *(looked up)* | Helper only: the zone, if the lookup by domain doesn't suit you |
| `CLOUDFLARE_SERVICE` | `http://<server>:8080` | Helper only: where the tunnel rule it adds sends traffic (NPM's HTTP port) |
| `CLOUDFLARE_ACCESS_EMAILS` | *(blank)* | Helper only: emails allowed through the Access login it creates (blank = skip Access) |

What lives where: **container variables** hold secrets and connections (above). **`/config/settings.json`** holds everything you arrange on the page (tiles, groups, pages, themes, layouts, Remote domain, chosen alert events). **`/config`** also holds `auth.json` (password hash), `session.key`, `totp.json`, `events.jsonl`, `backgrounds/` and `icons/`. Back up `/config` (Unraid's appdata backup does this).
