# Server Home (unraid-home)

> **Built entirely by AI.** This project was designed, written and tested entirely by Claude, an AI model made by Anthropic (Claude Sonnet 5.5, through Claude Code), working with its owner. The features have been tested, but not every situation has been, and no automated test replaces your own review. Before you expose it to the internet, do your own due diligence: read the Security section, keep the login on, use a strong password and 2FA, and check your Cloudflare, proxy and firewall settings yourself. You run it at your own risk.

A lightweight, self-populating homepage for an [Unraid](https://unraid.net) server. It reads the Docker API, finds every container, and shows each one as a tile with the right link, icon and running status, then adds everything you'd want around that: groups, pages, themes, a login with optional authenticator sign-in, alerts, uptime and update indicators, and optional automation for Nginx Proxy Manager and Cloudflare so your apps are reachable from the internet with almost no manual work.

It is one small Node.js process (no database, no npm dependencies) that stores everything in one folder, `/config`.

**Contents:** [What it does](#what-it-does) · [Settings page](#settings-page) · [Requirements](#requirements) · [Install](#install-on-unraid) · [First start](#first-start) · [Using the homepage](#using-the-homepage) · [Features in detail](#features-in-detail) · [Cloudflare and internet access](#cloudflare-and-internet-access) · [Security](#security) · [All settings](#all-settings) · [Updating](#updating-and-versions) · [Troubleshooting](#troubleshooting) · [Developing](#developing-on-a-pc)

## What it does

**Homepage**
- Auto-discovers Docker containers and keeps tiles up to date as containers come and go. Link, icon, name and group come from your Unraid templates and optional container labels.
- Optional start / stop / restart buttons on tiles (LAN only, off by default).
- Edit mode (from your home network) to rename, regroup, hide, pin, re-icon (or upload an icon), add custom links, add pages (tabs), and arrange groups as a grid, list, row, compact, columns or free-form.
- Hover summaries, one-click copy of an app's address, search, ten built-in themes with light/dark and a full custom theme editor (colours, glass effect, background image, custom CSS), export/import of themes and of all settings.
- Installable as an app on a phone or desktop (when served over https).

**Monitoring**
- Status dot per tile showing whether the app's public (Remote) address actually answers, unhealthy-container marks, and an **Update available** badge from Unraid's own update check.
- Stats strip: CPU, memory, load, temperature, uptime, array/cache usage.
- **Visitor history**: a dashboard of page loads, sign-ins, failures and blocked requests over the last day, month or year, kept as plain files in `/config` with no database.
- Alerts to **ntfy, Gotify, Discord, a generic webhook or email** for events you choose: lockouts, sign-ins from a new country, password or two-factor changes, apps going down/up, containers stopping, updates, and more.
- Activity log of sign-ins, failures, lockouts and changes.

**Security**
- Login with a salted scrypt password hash, lockout and throttling, optional authenticator-app sign-in with recovery codes, country allow/block lists, trusted LAN ranges, host allow-list, strict response headers, cross-site request protection.
- A separate, much smaller **remote view** for visitors coming through the internet: only apps that are really reachable from there, no editing. Signed in with the password, it can also switch to your **home-network links** for when you used the internet address from home.

**Automation (optional)**
- **Remote URLs** generated from one main domain (`https://<container>.example.com`).
- **Nginx Proxy Manager control**: see which apps have a proxy host, create the missing ones, remove the ones that shouldn't be reachable, add or remove them all at once, choose per app whether automatic creation may make its host, and mark apps "no proxy". Automatic creation is optional and off by default.
- **Cloudflare helper**: adds the wildcard DNS record, the tunnel rule and an optional Cloudflare Access login (preview first, add-only).

By default it only reads the Docker API (`GET /containers/json`) and cannot change anything. Start / stop / restart buttons exist but are **off** until you set `DOCKER_CONTROLS=true`.

## Requirements

- **Unraid** with Docker enabled (any recent 6.x or 7.x). It also runs on any Docker host, but update badges and the Unraid-template features assume Unraid.
- **Access to the Docker socket** (`/var/run/docker.sock`, mounted read-only) or a socket proxy via `DOCKER_HOST`.
- A **GitHub account** if you build the image with the included workflow (recommended), or any machine with Docker to build it by hand.
- For internet access (all optional): a **domain on Cloudflare**, a **Cloudflare Tunnel** (cloudflared) and, if you want automatic proxy hosts, **Nginx Proxy Manager**.
- A browser from the last few years. Installing as an app and the service worker need https (your tunnel domain provides it).

## Install on Unraid

### From Community Applications (easiest)

Unraid-Home is available in **Unraid's Community Applications**:

1. Open the **Apps** tab on your Unraid server and search for **Unraid-Home**.
2. Click **Install**. The template is filled in already, with the image `ghcr.io/rcodehub/unraid-home:latest`.
3. Check the port (default **8484**) and the folder mappings (see [Folder mappings](#folder-mappings) below), then **Apply**.
4. Open `http://<server-ip>:8484`. Everything else is set on the homepage's **Settings** page.

Updates then show up on the **Docker** tab like any other app.

The steps below are only needed if you'd rather build the image yourself or add the container by hand.

### Building it yourself (optional)

#### 1. Get an image

**Option A: GitHub.** Push this folder to a GitHub repository. The workflow in `.github/workflows/build.yml` runs the tests and builds `ghcr.io/<your-username>/unraid-home:latest` on every push to `main` (it also publishes `:<commit>` tags, and `:1.0.0` / `:1.0` when you push a tag like `v1.0.0`). In the repository's *Packages* settings make the package **public** (or log Unraid into ghcr.io). Updates then work from the Docker tab like any other app.

**Option B: build on the server.** Copy the folder to e.g. `/mnt/user/appdata/unraid-home-src`, then in the Unraid terminal:

```
docker build -t unraid-home:latest /mnt/user/appdata/unraid-home-src
```

Use `unraid-home:latest` as the Repository below. Unraid shows the update status as "not available" because there is no registry to check.

#### 2. Add the container

1. Edit `unraid/unraid-home.xml` and set `<Repository>` (and `<TemplateURL>` if you host the template yourself) to your image.
2. Copy it to the flash drive as `/boot/config/plugins/dockerMan/templates-user/my-unraid-home.xml` (Unraid only lists user templates whose names start with `my-`).
3. **Docker → Add Container**, choose **my-unraid-home** from the Template dropdown, check the port (default **8484**) and the folder mappings, and **Apply**. Everything else is set afterwards on the homepage's Settings page.

Without the template:

```
docker run -d --name unraid-home --restart unless-stopped \
  -p 8484:8080 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v /mnt/user/appdata/unraid-home:/config \
  -v /boot/config/plugins/dockerMan/templates-user:/templates:ro \
  -v /var/lib/docker/unraid-update-status.json:/unraid-update-status.json:ro \
  -v /mnt/user:/mnt/user:ro -v /mnt/cache:/mnt/cache:ro \
  ghcr.io/rcodehub/unraid-home:latest
```

(Use `unraid-home:latest` instead if you built the image on the server.)

Open `http://<server-ip>:8484`.

### Folder mappings

| Container path | Mode | Needed? | Purpose |
|---|---|---|---|
| `/var/run/docker.sock` | read-only | **yes** | Discover containers |
| `/config` (e.g. `/mnt/user/appdata/unraid-home`) | read-write | **yes** | All settings, password hash, 2FA, themes, uploaded images, activity log, visitor history |
| `/templates` (`/boot/config/plugins/dockerMan/templates-user`) | read-only | no | Hover summaries from each app's Unraid template Overview text |
| `/unraid-update-status.json` (`/var/lib/docker/unraid-update-status.json`) | read-only | no | "Update available" badges |
| `/mnt/user`, `/mnt/cache` | read-only | no | Array and cache usage in the stats strip |

## First start

1. **Get the password.** If you didn't set `PASSWORD`, one is generated and printed **once** in the container log (Docker tab → unraid-home → Logs). Write it down.
2. Open the page and sign in. Your containers are already there.
3. Click **Edit** (from your home network) to tidy up: rename, regroup, hide, pin, set the page title.
4. Optional next steps, each in Edit mode or the container settings: [alerts](#alerts), [authenticator sign-in](#activity-log-and-two-factor), [uptime/update indicators](#status-updates-and-stats), [internet access](#cloudflare-and-internet-access).

## Using the homepage

### How discovery works

For each container it picks, in order:

| | Where it comes from |
|---|---|
| **Link** | `homepage.url` label → the **WebUI** field from the container's Unraid template (`net.unraid.docker.webui`) → a guess from the first published web-looking port |
| **Icon** | `homepage.icon` label → the **Icon URL** from the Unraid template → [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) matched by image name → a coloured letter |
| **Name / group** | `homepage.name` / `homepage.group` labels, else container name / "Apps" |

Unraid's `[IP]` and `[PORT:xxxx]` placeholders are resolved the same way the Docker tab does it: published ports are mapped to the host port, and containers on `br0` (their own LAN IP) link to that IP directly.

The page re-scans every 15 seconds, so new containers appear on their own (automatic refreshing pauses while you're in Edit mode, so the page never moves under you). Stopped containers are shown dimmed.

### Copying links

Each tile with a link has a small copy button that copies the app's root address — any path in the link (like `/web/index.html` or `/system/status`) is left off. It offers **Copy with port** (`http://192.168.1.10:8989`), **Copy without port** (`http://192.168.1.10`) and **Copy without http://** (`192.168.1.10:8989`); links with no port get just the URL and the no-`http://` version. It works on plain `http://` LAN addresses too.

### Hover summaries

Hover over a tile (or tab to it) for a small popup with a short description of what the app is, plus its image, how long it has been up, and its category. The summary comes from, in order:

1. the container label `homepage.summary`,
2. the **Overview** text from the app's Unraid template, if you map the templates folder (the template adds a read-only path `/boot/config/plugins/dockerMan/templates-user` → `/templates`; only the name, repository, overview and category are read, never ports, paths or variables),
3. the image's own description label (`org.opencontainers.image.description`, which many images set),
4. a built-in list of about 90 popular apps (Plex, Sonarr, Pi-hole, Home Assistant, Grafana...).

Overrides: in Edit mode a tile has a **Summary** box (the auto-detected text shows as its placeholder). Custom links use the same box, and the popup also appears for them. Over the internet the popup shows the summary only. It isn't shown in Edit mode, and on touch screens it appears when a tile gets keyboard focus rather than on hover.

### Customising tiles

Click **Edit** on the page. Each container tile gets a **Remove** button (or **Show** to bring a removed one back), and clicking a tile lets you rename it, change its link or icon, or move it to another group. Blank fields fall back to the detected value, so a container whose template changes later still updates. **+ Add link** adds tiles for things that aren't containers (router, VMs, other servers).

Also in Edit mode:

- **Title** — the page title becomes a text box. Clearing it falls back to the `TITLE` variable.
- **Groups** — add a group with the box at the bottom, rename one by clicking its name, reorder with ↑ / ↓, and delete with ✕ (anything in it moves to "Apps"). Renaming a group onto an existing name merges the two.
- **Group layouts** — each group has a layout menu: **Grid** (tiles wrap across the width, the default), **List ↕** (one per line, vertical), **Row ↔** (a single horizontal line that scrolls sideways) and **Compact** (small tiles, name only). Mix them however you like.
- **Page layout** — the **Groups** menu in the top bar switches between **stacked** (groups one under another), **side by side** (groups flow into columns, as many as fit your screen) and **free-form**. In free-form, drag a group by its ⠿ handle to put it anywhere on the page (it snaps to a small grid) and drag the corner to change its width; groups can overlap if you want them to. Switching to free-form starts from where the groups are now, and new groups appear in a row at the bottom. Positions are saved as percentages of the page width, so they scale with the window; on a phone, free-form falls back to one column in your group order.
- **Group order** — in stacked and side-by-side, drag a group's ⠿ handle onto another group to reorder (or use ↑ / ↓, which also work on a phone).
- **Moving tiles** — drag a tile onto another group, or (e.g. on a phone) open the tile and pick or type a group in its Group field. Tiles within a group are sorted A–Z.

### Themes and dark mode

- **☀ / ☾ button** (top bar) flips between light and dark instantly. The choice is remembered per browser, so your phone and your desktop can differ. In the **Theme** panel, **Auto** follows the device setting, and *Use this as the default for new visitors* sets what browsers you haven't chosen for yet will see.
- **Theme** button opens the panel. Pick one of the ten built-in themes (Default, Midnight, Nord, Dracula, Solarized, Forest, Rosé, Glass, High contrast, Terminal) — each has both a light and a dark version — or click **Customize…** to make your own. Changes preview live; **Save** keeps them, **Discard** puts things back.
- A custom theme controls: page, tile, text, muted, border and accent colours (separately for light and dark — flip the ☀/☾ button to edit the other one), an optional page gradient, title and group-heading colours, corner radius, border width, shadow, spacing, font, title size, tile transparency + blur ("glass"), a **background image** (upload one, or paste an address) with fit, fade and blur, and a free-form **Custom CSS** box.
- **Export** downloads the current theme as a `.theme.json` file; **Import** loads one into the editor.
- Uploaded backgrounds are stored in `/config/backgrounds/` (PNG, JPEG, WebP or GIF up to 8 MB). Deleting a theme doesn't delete its image file.
- Themes live in `settings.json` (`"themes"`, `"theme"`, `"mode"`), so they survive updates like everything else. Custom CSS can load images from other sites, so only paste CSS you trust; with `READ_ONLY=true` the Theme panel is hidden (the dark-mode button still works).

### The settings file (optional)

Every container is recorded in `/config/settings.json` (Unraid: `/mnt/user/appdata/unraid-home/settings.json`) the first time it's seen, keyed by container name:

```json
{
  "version": 2,
  "apps": {
    "grafana": {
      "hidden": true,
      "custom": {},
      "detected": { "name": "grafana", "image": "grafana/grafana:11.2.0", "url": "http://[HOST]:3001/", "icon": "...", "group": "Monitoring" },
      "firstSeen": "2026-10-17T18:20:00.000Z"
    },
    "plex": {
      "hidden": false,
      "custom": { "name": "Plex Media Server", "group": "Media" },
      "detected": { "...": "..." }
    }
  },
  "links": []
}
```

Theme settings are stored too (see above). Layout choices are stored alongside, e.g. `"layouts": { "Media": "list", "Bookmarks": "row" }` and `"pageLayout": "columns"` (or `"free"` with `"positions": { "Media": { "x": 5, "y": 40, "w": 30 } }` — left edge and width in % of the page, top in px); groups not listed use the grid.

- `hidden` and `custom` are yours; `detected` is refreshed on every scan and is just for reference.
- Entries survive container restarts, Unraid updates, reboots and re-creating this homepage container, as long as `/config` is mapped.
- If you uninstall an app its entry is kept, so reinstalling it (same container name) brings back your settings. Edit mode lists these under **Remembered, not on this server** with a **Forget** button.
- Stopped containers keep the link from when they were last running.
- You can edit the file by hand; changes are picked up within a few seconds. If you break the JSON, the page shows a warning and nothing is overwritten until it's fixed.
- New containers appear on the homepage automatically. A `homepage.hide=true` label sets the starting state for a new container; after that the file wins.

You can also set Docker labels on a container (Unraid: *Edit container → Advanced view → Extra Parameters*), e.g.

```
--label homepage.group=Media --label homepage.name="Plex Media Server"
--label homepage.hide=true
```

## Settings page

Everything the container can be configured with is also editable on the page: click **Settings** in the header (home network only). Options are grouped — the page, which apps appear, signing in and access, reaching apps from the internet, alerts, Nginx Proxy Manager, Cloudflare, visitor history, server information — and every one has a plain-English label and an explanation of what it does. Rarely-needed options are behind **Show advanced settings** in each group.

**Where a setting comes from**, highest priority first:

1. What you set on the Settings page — kept in `/config/options.json`
2. The container variable from the Unraid template
3. The built-in default

The exceptions are the few settings marked *Unraid template only* (the Docker address `DOCKER_HOST`, `TRUST_PROXY`, and the mapped folders `STATS_DISKS`, `UPDATE_STATUS_FILE`, `TEMPLATES_DIR`). They always come from the template, so the Settings page shows them read-only. The container needs them before it can read anything else, and changing one means editing the template and restarting.

**On the very first start** every variable your template actually sets is copied into `options.json`, so an existing install keeps the configuration it already has. The current template sets only the few template-only settings, so a new install starts with defaults and is configured on the page. From then on the page is in charge: editing the template again will not override something you changed on the page. **Reset** next to any setting forgets the page's value and hands that one setting back to the variable (or the default). A setting still coming from the template is marked *from the container*.

**Taking effect.** Most settings apply on the next request — change the title, the country filter or a Cloudflare token and it is live. A few are read once when the container starts: those are marked *needs a restart* and listed in a notice at the top after you save them.

**Secrets** (tokens, webhook addresses, the NPM and SMTP passwords) are stored in `options.json` with the same 0600 permissions as the other private files in `/config`, and are never sent to the browser — the page is only told whether one is set, and you can replace or clear it. The **login password is deliberately not there**: it has its own *Change password* flow and is only ever stored as a hash.

`options.json` is not part of Export settings, so a settings backup never contains your tokens.

## Features in detail

### Alerts
Set one or more of `NOTIFY_NTFY_URL`, `NOTIFY_GOTIFY_URL` + `NOTIFY_GOTIFY_TOKEN`, `NOTIFY_DISCORD_WEBHOOK`, `NOTIFY_WEBHOOK_URL` (a JSON POST), or email (below) and a **Security** panel appears in Edit mode. Tick which events should alert you: lockouts, sign-ins from a new country, password / two-factor changes, recovery-code use, blocked edits, geo blocks, an app going down or coming back, a container stopping, an update being available, proxy hosts or Cloudflare records being created. Settings → Alerts has a **Send test** button for each channel on its own, so you can check email without firing every other channel too. Alerts are de-duplicated and capped (30 per hour) so a bot can't flood your phone. `NOTIFY_EVENTS` sets the starting selection.

**Email**: set `NOTIFY_SMTP_HOST`, `NOTIFY_EMAIL_TO` (one or more addresses, comma-separated), and normally `NOTIFY_SMTP_USER` / `NOTIFY_SMTP_PASSWORD` and `NOTIFY_EMAIL_FROM`. `NOTIFY_SMTP_PORT` defaults to 587 with STARTTLS; use 465 for implicit TLS, or `NOTIFY_SMTP_SECURITY=none` for a plain local relay on port 25. **Gmail requires an app-specific password.** Gmail won't accept your normal Google password for this. Turn on 2-Step Verification for the account, then create an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) (Google Account → Security → 2-Step Verification → App passwords), and use that 16-character password as `NOTIFY_SMTP_PASSWORD`. Settings: `NOTIFY_SMTP_HOST=smtp.gmail.com`, `NOTIFY_SMTP_PORT=587`, `NOTIFY_SMTP_USER=you@gmail.com`, `NOTIFY_EMAIL_TO=you@gmail.com`. If you see "Gmail refused the login" when you send a test alert, it's this. Other providers with 2-step verification (Outlook/Microsoft 365, Yahoo, iCloud) have the same requirement; your provider's help page calls it an "app password". Google Workspace accounts may also need an admin to allow app passwords. `NOTIFY_SMTP_INSECURE_TLS=true` accepts a self-signed server certificate. The password is kept in the container's settings.

### Activity log and two-factor
Edit mode shows recent sign-ins, failures, lockouts and changes (stored in `/config/events.jsonl`, last 500). Under **Security** you can set up an **authenticator app** (scan the QR code, confirm with your password); you get 8 one-time recovery codes. Once it's set up, the login page accepts either the password **or** a code from the app (or a recovery code) on its own. The page says so, and it only ever sends one of the two: typing in one box clears the other, so you can't accidentally fill in both (the server would use the password and ignore the code). A code alone is easier to guess than a password, so wrong codes count toward the lockout and an address that is locked out can't use a code at all. Because the password still works by itself, this is a convenience, not an extra barrier; the authenticator is there for convenience, e.g. signing in from a phone without typing the password. If you lose both the app and the codes, delete `/config/totp.json` and restart the container.

### Visitor history (the Visitors panel)

A dashboard of who has been reaching the page, kept in a **flat file store in `/config/analytics`** — no database server, no second container, nothing to install. Open **Edit mode → Visitors** from your home network.

**What it records.** One entry per page load (not per request: scripts, icons and the page's own refreshing are not counted), every sign-in and failed sign-in (and which of password, authenticator or recovery code was used), every lockout, and every request turned away by the country filter, the host allow-list, the rate limit, the cross-site check or the LAN-only edit rule. Also password and two-factor changes, container start/stop/restart, and:

- **Scans** — a request for a path this app doesn't have, which is nearly always a bot trying `/wp-login.php`, `/.env`, `/.git/config` and the like. The dashboard lists the most-probed paths, so you can see what is being tried. Nothing reached anything; these are 404s. The handful of paths browsers and phones ask for out of habit (`/favicon.ico`, `/robots.txt`, uploaded icons that have since been deleted) are ignored so the list stays useful.
- **Apps opened** — which tiles actually get clicked, so you can see what you use and what to pin or remove. The page posts a few bytes in the background when you open a tile; it's one small request per click, so human-rate, and it never delays opening the app. Opens from the remote view count too, though the dashboard itself stays on the LAN.
- **App availability** — the Remote URL check already runs every `UPTIME_MINUTES` for every tile, so the result of each check moves a counter and only a change of state is written to the log. That gives "Sonarr 99.2% over 30 days, 4 outages" for no extra work. It measures the whole path (Cloudflare → tunnel → proxy → app) as seen from this container, so a red figure can mean the route broke rather than the app.

**What the panel shows.** Pick 7 days, 30 days, 90 days or a year, then:
- Tiles for page loads (split into home network and outside), visitors a day, apps opened, sign-ins (with the method used), blocked requests and scans.
- A chart of page loads a day, split home network vs outside.
- A chart of failed sign-ins and blocked requests a day.
- Most opened apps, top countries, busiest addresses and browsers.
- Most probed paths, and a per-app availability table with checks, missed checks and outages.
- The most recent failed sign-ins and blocked requests, with time, address, country and reason.
- **Click any address** (here, in busiest addresses, or in the Activity log) for a popup about it: who it is registered to — network name, owner, address range, country, registry, registration dates and the abuse contact, looked up through [RDAP](https://about.rdap.org/) (the modern WHOIS) via rdap.org — its reverse DNS name, and everything this server recorded from it (first and last seen, countries, what it did, which paths it scanned, its latest events). Buttons open the address on whois.com, AbuseIPDB, ipinfo.io, Shodan and Hurricane Electric's BGP toolkit in a new tab. Addresses on your own network are never looked up anywhere, and answers are kept for a day.
- **Show numbers** turns the charts into a plain table, and **Download CSV** saves one row per day.

**Getting there.** On your home network a **Visitors** button sits next to **Edit** in the header, so you can open the dashboard without going into Edit mode; it is also a panel inside Edit mode. The button never appears over the internet.

**The files**, both plain text you can read, grep or delete:

| File | What it holds | Kept for |
|---|---|---|
| `/config/analytics/YYYY-MM-DD.jsonl` | One JSON object per line: every event of that day with its time, address, country and reason | `ANALYTICS_RAW_DAYS` (30) |
| `/config/analytics/daily.json` | One small rolled-up row per day: totals, countries, busiest addresses, browsers | `ANALYTICS_DAYS` (365) |

Writes are buffered, so a burst of traffic is a handful of disk writes rather than one per hit, and each day file is capped so a long scan can't fill your disk. The rolled-up file is what the year view reads, so a year of history costs well under a megabyte. If the container is killed outright, the current day is rebuilt from its raw log at the next start.

**Addresses and privacy.** `ANALYTICS_IP_MODE=full` (the default) records each visitor's address, which is what you want for spotting an attacker on your own server. `masked` drops the last part of the address (`203.0.113.77` → `203.0.113.0`), and `none` records no addresses at all. The dashboard is never shown over the internet, only from your LAN, and the full user-agent string is never stored — only a family name such as "Chrome on Windows" or "bot".

**Turning it off.** `ANALYTICS=false` records nothing and creates no files. The shorter **Activity log** under Security is separate and stays either way.

### Connection status

If Nginx Proxy Manager or the Cloudflare helper is set up, a **Connections** panel at the top of the Visitors page (and a line in each of their own Edit-mode panels) says whether this container can actually reach them right now:

- **Nginx Proxy Manager** — signs in with `NPM_USER` / `NPM_PASSWORD` and counts your proxy hosts. "Signed in to http://192.168.5.105:7818 · 14 proxy hosts" means the address, the login and the user's permissions are all right. A failure names which of those went wrong.
- **Cloudflare** — looks up `CLOUDFLARE_TUNNEL_ID` with your API token. "Tunnel “home” is healthy, 4 connections" means the token works, the account and tunnel ids match, and cloudflared is connected. The chip turns red if the tunnel is `degraded`, `down` or `inactive`, which is usually cloudflared being stopped on the server.

Each check is a real call to someone else's API, so results are cached for a minute; **Check again** forces a fresh one. Checks only run from your home network, never through the tunnel.

### Status, updates and stats
- A coloured dot on a tile shows whether its **Remote URL** answers over the internet (checked every `UPTIME_MINUTES`, default 5; a single miss is held back so blips don't alert). A red/amber mark shows an unhealthy container. Turn off with `UPTIME_CHECKS=false`.
- **Update badges** use Unraid's own update check. Map `/var/lib/docker/unraid-update-status.json` to `/unraid-update-status.json` (read-only; the template has it). This file format is read from Unraid's current behaviour and may differ on your version; the Monitoring panel in Edit mode says whether it was understood.
- The **stats strip** (CPU, memory, load, temperature, uptime, disks) reads `/proc` and `/sys`. For disks, map `/mnt/user` and `/mnt/cache` read-only (or set `STATS_DISKS="Array=/mnt/user,Cache=/mnt/cache"`). `SHOW_STATS=false` hides it.

### Container controls (start, stop, restart)

Optional and **off by default**. Set `DOCKER_CONTROLS=true` and every app tile gets a small power button (visible on hover, always on touch screens) when you're on your home network. It offers **Restart** and **Stop** for a running container, or **Start** for a stopped one; Stop and Restart ask for confirmation. It never appears over the internet or in the remote view, requires being signed in, and the server also refuses the request itself if it didn't come from your LAN or if `READ_ONLY=true`. The homepage can't stop itself (use the Unraid Docker tab for that), and only containers it can currently see are accepted. Each action is logged in the activity log and, if you tick it in the Security panel, can alert you.

This needs more access than the rest of the app: starting and stopping containers is a *write* call to the Docker API, so the app can now change your containers, not only read them. The `:ro` flag on the socket mount does **not** limit this (Docker ignores it for API calls); that is true of the socket mount in general. If you point `DOCKER_HOST` at a socket proxy, it must allow it: for [tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy) set `CONTAINERS=1`, `POST=1` and `ALLOW_START=1`, `ALLOW_STOP=1`, `ALLOW_RESTARTS=1` (and keep everything else off). Leave `DOCKER_CONTROLS` off if you don't want the page to have this power.

### Pages, pins, icons, backup, app install
- **Pages**: Edit mode > Pages. Add a second page and tabs appear; each group has a page menu in its header. Search looks across every page.
- **Pin** (the star in Edit mode) puts a tile in a Pinned row on every page.
- **Upload an icon** in the tile editor (PNG, JPEG, WebP, GIF up to 512 KB; stored in `/config/icons`).
- **Backup**: Export / Import settings in Edit mode (a `settings.json.bak` is made before an import). Passwords, 2FA and uploaded images live in `/config`; back that folder up (Unraid's appdata backup does).
- **Browser bookmarks**: the **Bookmarks** link beside the clock opens a small window that downloads every app as a bookmarks file that Chrome, Edge, Firefox and Safari can import, all inside one folder ("Server" unless you rename it). Choose home-network addresses, internet addresses (only apps really reachable from the internet), or both in two sub-folders; a sub-folder per group; and whether hidden apps are included. It works on the internet view too when you are signed in. Importing again adds a second copy, so delete the old folder first. To keep the folder up to date by itself instead, use the browser extension ([Browser bookmark sync](#browser-bookmark-sync-extension)).
- **Install as an app**: over https (your tunnel domain) your browser offers "Install" / "Add to Home screen". Nothing is cached offline.

### Browser bookmark sync (extension)

The bookmarks file is a one-off copy. To have a bookmarks folder that **keeps itself up to date** — new containers added, renamed ones updated, removed ones deleted — install the small **Unraid Home Bookmarks** extension. It works in Chrome, Edge, Brave and other Chromium browsers (a Firefox version is planned).

**[⬇ Download the extension (unraid-home-bookmarks.zip)](https://github.com/rcodehub/unraid-home/releases/download/bookmarks-extension/unraid-home-bookmarks.zip)** — always the newest version. Your homepage offers the same file: the **Bookmarks extension** link at the bottom of the page, or **Download extension** in the Bookmarks window (home network only). The source is the [`extension`](extension) folder of this repository.

1. Unzip it somewhere it can stay (for example Documents). It makes a folder called `unraid-home-bookmarks`.
2. Open `chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode**, click **Load unpacked**, and pick that folder. Leave the folder where it is: the browser runs the extension from it. To update, unzip a newer download over it and press the reload button on the extension's card.
3. The extension's settings page opens from its toolbar button (**Settings**). Enter your homepage's address as you open it at home (for example `http://192.168.5.105:8484`), choose the folder name, where it goes (bookmarks bar or Other bookmarks), which addresses (home network, internet or both), group sub-folders and hidden apps, and how often to sync (every 15 minutes by default). **Save and sync** asks the browser to let the extension read from that one address, then syncs.

How it behaves:

- It reads `GET /api/bookmarks` from your homepage, which only answers on your home network (and is read-only). **Away from home it simply can't reach it, and nothing changes.** It also leaves the folder alone if the homepage lists nothing at all, so a hiccup never empties it.
- **It owns that one folder**: anything you add inside it is removed at the next sync. It never touches any other bookmark. If a folder with that name already exists there (say you imported the bookmarks file earlier), it takes it over.
- Changes are made in place (renamed, moved, re-pointed) rather than deleting and re-adding, so the browser's own sync carries them to your other devices — including phones, which can't run extensions. If two computers run the extension, they both look after the same synced folder instead of making a second one.
- If you turned on the home-network login (`REQUIRE_LOGIN_LAN`), sign in to the homepage once in that browser; the extension uses that sign-in.
- The toolbar button shows the last result, **Sync now**, **Settings** and **Open homepage**; a red **!** means it needs attention (address not set, permission not given, or the homepage asked for a login).

Developer mode in Chrome may occasionally remind you that an unpacked extension is installed; that's expected for an extension that isn't from the Chrome Web Store.

## Cloudflare and internet access

The recommended way to reach the page (and your apps) from outside is a **Cloudflare Tunnel**: nothing is opened on your router, Cloudflare terminates https, and you can add Cloudflare Access (a login in front of everything) and country rules.

```
Browser ──https──▶ Cloudflare ──tunnel──▶ cloudflared ──http──▶ Nginx Proxy Manager (port 8080) ──▶ each app
                  (DNS, TLS, Access,                            (one proxy host per app)
                   WAF, country rules)
```

Server Home itself can be one of the apps behind this, and it decides what an internet visitor may see: the **remote view** (only apps with a Remote URL, no editing).

### What you set up, in order

1. **A tunnel.** In Cloudflare Zero Trust → Networks → Tunnels, create a tunnel and run cloudflared on the server (the Unraid "cloudflared" template works). Note the **tunnel ID** and your **account ID**.
2. **Main domain on this app.** Set `REMOTE_DOMAIN=example.com` (or type it in Edit mode → *Remote domain*). Every container with a web UI now gets `https://<container-name>.example.com` as its Remote URL. Give a tile its own Remote URL, or type `-` to keep it off the internet.
3. **A route for every hostname.** The simplest is one wildcard: a tunnel public hostname `*.example.com` → `http://<server-ip>:8080` (Nginx Proxy Manager's HTTP port, with no TLS and no forced https in NPM, because Cloudflare already ends TLS), plus a wildcard DNS record `*.example.com` CNAME to `<tunnel-id>.cfargotunnel.com` (proxied). The **Cloudflare helper** below can create both.
4. **A proxy host per app in NPM**, forwarding `sonarr.example.com` → `http://<server-ip>:8989` and so on. The **NPM sync** below creates them all.
5. **Cloudflare Access (strongly recommended).** Put a login in front of `*.example.com` (Zero Trust → Access → Applications → self-hosted, policy "allow" for your email/SSO). The helper can create this too. Note that it also gates apps with their own mobile clients (Plex, Home Assistant app, etc.); give those a bypass policy or leave them off the wildcard.
6. **Tell the app it's behind Cloudflare.** Defaults already do: `TRUST_PROXY=true` reads the real visitor address and country from Cloudflare's headers, and `REMOTE_READ_ONLY=true` means editing only works from your LAN.

### Cloudflare helper (Edit mode → Cloudflare)

Set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TUNNEL_ID` and the Remote domain. **Preview** shows what is missing; **Add** creates it:

| Step | What is added |
|---|---|
| Access (only if `CLOUDFLARE_ACCESS_EMAILS` is set) | A self-hosted Access app for `*.example.com` with an allow policy for those emails |
| Tunnel rule | Ingress rule `*.example.com` → `CLOUDFLARE_SERVICE` (default `http://<server>:8080`), inserted before your catch-all; all other rules untouched |
| DNS | Proxied CNAME `*.example.com` → `<tunnel-id>.cfargotunnel.com` |

It applies Access first, then the tunnel rule, then DNS, so nothing is exposed before it is protected. It **only adds**: an existing record, rule or Access app is never edited or deleted, and a conflicting one is reported as "differs" and left alone.

**API token** (Cloudflare → My Profile → API Tokens → Create Custom Token): *Zone → DNS → Edit*, *Zone → Zone → Read* (for your zone), *Account → Cloudflare Tunnel → Edit*, and *Account → Access: Apps and Policies → Edit* only if you use the Access step. Limit it to your account and zone. The token is kept only in the container settings, never in `settings.json`.

Limits and honesty notes:
- Tunnel rules can only be changed through the API for tunnels **managed from the Cloudflare dashboard**, not tunnels driven by a local config file.
- It was written against Cloudflare's documented v4 API and tested against a mock of it, **not a live account**. Use Preview first and check the result in the Cloudflare dashboard.
- Every change is logged in the activity log (and can alert you).

### Nginx Proxy Manager (the Proxies page)

Set `NPM_URL` (the NPM **admin** address — the address you open NPM's own admin page on (its port 81 in the container, usually :7818 on Unraid) — not the 80/443 port it serves your proxied sites on — e.g. `http://192.168.5.105:7818`), `NPM_USER`, `NPM_PASSWORD` (a dedicated NPM user with only *Proxy Hosts: Manage* and no two-factor), and optionally `NPM_FORWARD_HOST` (your Unraid IP). The **Proxies** button at the top opens a page that lists each app's host name and target and what NPM has for it, with filters for *Needs attention*, *Missing*, *In place*, *No proxy* and *Points elsewhere*; **Create** adds the ticked ones, **Remove** deletes one from NPM, and **No proxy** keeps an app from ever getting one. Hosts are created with Websockets and Block Common Exploits on, no certificate and no forced https. Automatic creation is off by default and can be turned on in Settings. It never edits a host, and only deletes one when you press Remove and confirm. Details in [Security → Nginx Proxy Manager sync](#nginx-proxy-manager-sync).

### Country and host filtering

`GEO_ALLOW=US,CA` (or `GEO_BLOCK=CN,RU`) filters internet visitors using Cloudflare's `CF-IPCountry` header; LAN traffic is never filtered. `ALLOWED_HOSTS` restricts which host names may reach the app. Cloudflare's own WAF rules do the same job earlier, so use either or both.

## Security

*This project was written entirely by AI and has not been tested in every situation. Treat the points below as a starting point and do your own due diligence before exposing it to the internet.*

The page has a login and a set of hardening measures that apply whether or not you expose it to the internet. The step-by-step internet setup is in [Cloudflare and internet access](#cloudflare-and-internet-access).

### Login

- **Password** — set the `PASSWORD` variable (12+ characters), or leave it blank: on first start a random password is generated and printed **once** in the container log (Unraid: Docker tab → unraid-home → Logs). It is stored in `/config/auth.json` as a salted **scrypt hash**, never as readable text or a reversible encryption (there's nothing to decrypt, so there's no key to steal). The file is mode 600. Lost it? Delete `auth.json`, restart, and a new one is generated. Set `PASSWORD` and it takes over (and can't be changed from the page).
- **Change password** — in Edit mode, from your home network. Changing it signs every other device out.
- **Who has to sign in** — by default **your home network does not**: anyone who can reach the page on your LAN sees it and can change it without a login, which is how most homepages work. Traffic from the internet always needs the login, whatever you set. Turn `REQUIRE_LOGIN_LAN=true` (or tick *Ask for the login on my home network too* in Edit mode → Security) to require it at home as well. You can always sign in deliberately even when it isn't required — that is how you change the password or set up an authenticator.
- **How long a sign-in lasts** — two idle timeouts, in minutes, with **0 meaning never**: `SESSION_TIMEOUT_LAN` (default **0**, never) and `SESSION_TIMEOUT_REMOTE` (default **30**). Both are also editable in Edit mode → Security, and the page's setting wins over the variable. They are *idle* timeouts counted from the last time you used the page, so a tab you keep using never signs you out. Which one applies is decided per request from where that request comes from, so a session started at home does not become an unlimited session for someone using the cookie from the internet. `MAX_SESSION_DAYS` (7) caps the total life of a session that has a timeout; it does not apply when the timeout is 0. The old single `SESSION_HOURS` still works if you have it set, and then decides both.
- **Sessions** — signed, HttpOnly, SameSite=Lax cookies (Secure when you're on https). The signing key is generated into `/config/session.key`. Changing the password signs every device out.
- **Brute-force protection** — `LOGIN_MAX_ATTEMPTS` (5) wrong passwords within `LOGIN_WINDOW_MINUTES` (15) lock that address out for `LOGIN_LOCKOUT_MINUTES` (15); each repeat doubles the lockout, up to a day. The correct password still works while an address is locked out (and clears the lockout), but a locked-out address may only try once every 10 seconds, so guessing isn't any faster. Set `LOCKOUT_ALLOWS_PASSWORD=false` for a hard lockout that refuses even the right password until it ends. If many different addresses are guessing at once, logins are throttled for everyone to one attempt every couple of seconds. All requests are also rate limited per address (`RATE_LIMIT_PER_MIN`, 600), `/api/health` included. Lockouts count per IPv4 address and per IPv6 **/64**, so an attacker who has a whole IPv6 block can't use a fresh address for each guess. Failures and lockouts appear in the container log.
- **`TRUSTED_NETS`** — optional list of LAN addresses/CIDRs (e.g. `192.168.1.0/24`) that skip the login. It never applies to traffic that arrived through a tunnel or reverse proxy, even though that traffic comes from a private address.
- **Locking the page** — `READ_ONLY=true` (Settings → The page → *Require signing in before anything can be changed*) lets anyone look but nobody change anything until they sign in with the password. Useful when the page is open to everyone on your network and you don't want it rearranged. **Signing in lifts the lock**, including for the setting itself, so it can always be undone from the page — there is no way to lock yourself out. It has no effect while the login is off, because there would be nothing to sign in with, and the page refuses to set it in that case.
- **`AUTH=off`** — turns the login off. Only do that if something else already protects the page.

### Using it over the internet (summary)

1. Point the tunnel at `http://unraid-home:8080` (or the server IP and your port). Leave `TRUST_PROXY` at its default so the real visitor address and country are read from Cloudflare's headers.
2. **Put Cloudflare Access in front too** (Zero Trust → Access → Applications, allow only your email/SSO). The built-in login is a second layer, not a replacement.
3. **Remote URLs** — Edit a tile and fill in **Remote URL** (e.g. `https://sonarr.example.com`). Over the internet the page shows **only tiles that have a Remote URL**, linking to that address; on your LAN everything works as before and uses the normal link. The remote view never receives container images, hidden tiles or settings, and only someone signed in with the password ever gets LAN addresses (see *Home-network links* below). Containers can also set it with the label `homepage.remote-url`. Each remote hostname needs its own tunnel route, and should have its own Access policy.
   **Automatic Remote URLs** — instead of filling each one in, set your main domain: the `REMOTE_DOMAIN` variable, or the **Remote domain** box at the bottom of Edit mode (the page's setting wins over the variable). Every container with a web UI then gets `https://<container-name>.<domain>` (e.g. `https://sonarr.example.com`) unless you give it its own Remote URL or a `homepage.remote-url` label. Type `-` in a tile's Remote URL box to keep that tile off the remote view. Containers with no web UI (databases and the like) and custom links are never auto-exposed. `REMOTE_URL_TEMPLATE` changes the pattern (default `https://{name}.{domain}`). You still need a tunnel route (and ideally an Access policy) for each hostname; a wildcard route such as `*.example.com` covers them all.

   **Only apps that really answer** — with Nginx Proxy Manager set up, an automatic address only appears on the remote view when NPM has a proxy host for it (forwarding to the app's address and port, or to its container name the usual Unraid way), so internet visitors don't get tiles that lead nowhere (or a list of everything you run). An address you typed into a tile yourself, or set with a label, always shows, since it may be served by something other than NPM. The page reads NPM's host list at most once a minute, and again straight after any change on the Proxies page; if NPM can't be reached it keeps using the last list it saw. `REMOTE_ONLY_PROXIED=false` turns this off.

   **Home-network links** — signed in with the password over the internet, a **Links: Internet / Home network** switch appears at the top. *Home network* lists your apps by their LAN addresses, including ones that aren't shared to the internet, for when you opened the internet address but are actually at home. The server can't see your LAN address through the tunnel, so it compares your public address with its own (looked up from Cloudflare every 30 minutes) and starts on *Home network* when they match; your own choice is remembered per browser. A match is only a hint — providers that share one address between many customers would match too — so it never counts as being on your home network: no Edit, no Settings, and the login is still required. LAN addresses come from `HOST_IP`, or the address you last opened the homepage by at home. Nobody who isn't signed in ever gets them, and `REMOTE_LAN_LINKS=false` turns the switch off.
4. **Remote edits are off** (`REMOTE_READ_ONLY=true`, the default): editing, theme changes and password changes only work from your home network. The dark-mode button still works everywhere.
5. **Geo filtering** — `GEO_ALLOW=US,CA` lets only those countries in; or `GEO_BLOCK=CN,RU` refuses those. Country comes from Cloudflare's `CF-IPCountry` header (the app has no IP database of its own), which is only trusted when it arrives from a private address, so it can't be forged from the internet. Traffic from your LAN is never geo-filtered. Unknown country is `XX`, Tor is `T1`; with an allow-list, unknown is refused. Cloudflare's own WAF country rules do the same job before traffic reaches your server, so use whichever you prefer (or both).

### Nginx Proxy Manager sync

If you use [Nginx Proxy Manager](https://nginxproxymanager.com/) behind the tunnel, the app can create the proxy hosts for you instead of you adding each one by hand.

1. In NPM, create a separate user (Users → Add User) with **Proxy Hosts: Manage** and everything else hidden, and **no two-factor login**. Don't reuse your admin account.
2. On this container set `NPM_URL`, `NPM_USER` and `NPM_PASSWORD`. **`NPM_URL` is the NPM *admin* address** — the address you open NPM's own admin page on (its port 81 in the container, usually :7818 on Unraid) — not the 80/443 port it serves your proxied sites on — for example `http://192.168.5.105:7818`. Pointing it at the proxy port is the usual mistake; the connection check then reports HTTP 405. `NPM_FORWARD_HOST` is the address NPM should forward to (your Unraid IP); if blank it uses the host in `NPM_URL`.
3. Open the page from your home network and click **Proxies** at the top (it appears once NPM is set up; Edit mode has a shortcut to it too). The page checks NPM as it opens and lists, for every app with a web UI and a Remote URL, the host name (e.g. `sonarr.example.com`), where it forwards (`http://192.168.5.105:8989`, the app's published port) and what NPM has for it. Missing ones for apps on your homepage are ticked; untick any you don't want, then **Create**.
4. Each host is created like one you'd add by hand: Websockets on, Block Common Exploits on, and **no certificate and no forced HTTPS** (Cloudflare ends TLS; the tunnel reaches NPM over plain HTTP, so forcing HTTPS here would loop). Set `NPM_ACCESS_LIST_ID` to put an NPM access list on every new host.

**Anything with a proxy host can be reached by anyone who guesses its address**, whether or not it's on your homepage. Hiding a tile doesn't remove its host, so the panel keeps listing hidden apps and flags any that still have one as **reachable**, at the top of the list. It also lists hosts under your main domain that no container uses any more (**no container**), for example one left behind by a container you deleted.

- **Remove** deletes that proxy host from NPM, after you confirm. It's offered for the host that answers for an app's address, and for one under your main domain that no container uses. A host that answers for an app's address but sends the traffic somewhere else is listed under **Points elsewhere**: it's never changed automatically, and removing it asks a second time, saying what stops being reachable. Deleting a host removes every address it answers for, so the row says when it serves other names too. Removing an app's host also unticks its **Auto-create**, so the automatic-creation timer doesn't quietly put it back; **Create** or **Add all missing** still can.
- **Add all missing** creates every missing host for apps on your homepage, and **Remove all** deletes every host in the list (including ones that point elsewhere). Both ask first and name the addresses. Remove all leaves your automatic-creation setting as it is and unticks Auto-create for each app whose host it removed.
- **Auto-create**, on each app's row, decides whether automatic creation may make that app's host. Unticked, the timer skips it, but **Create** and **Add all missing** still can.
- **Rename** gives an app another name in its address: `npm.example.com` instead of `nginxproxymanager.example.com`. Type the new name (letters, numbers and dashes) and Save; a blank name, or **Use <container name>**, goes back to the container's own name. If the app already has a proxy host, ticking *Rename its proxy host in Nginx Proxy Manager too* (on by default) changes that host's address in NPM straight away — only the address, nothing else about the host. Unticked, the old host is left as it is and listed as having no container, ready to remove, and the new address shows as missing until you create it. A name another app or another NPM host already uses is refused. Tiles, bookmarks, the internet view and automatic creation all use the new address. Rename only covers addresses made from the main domain; one you typed into a tile's Remote URL, or set with a label, is changed there. If the host has an SSL certificate, it was issued for the old name, so request a new one in NPM afterwards; and if Cloudflare has a route per name rather than one wildcard, add one for the new name.
- **No proxy** is stricter: a host is never created for that app, automatically, by **Create** or by **Add all missing**. **Allow proxy** undoes it, and so does creating one for it by hand.
- **Automatic creation** (off by default; switch it on, pick its scope and interval right on the Proxies page, or in Settings → Nginx Proxy Manager) creates hosts on a timer, every `NPM_SYNC_MINUTES` (default 10). Choose whether it covers **only containers added from now on** (the default: anything already on the server is left for you to decide) or **every app with a web page**, which creates all the missing ones straight away and fills in any that go missing later. Either way it skips hidden apps, apps set to no proxy and apps with Auto-create unticked, and it never removes anything. Changes apply without a restart.

Only containers are synced; custom links aren't. The NPM password is stored in `/config/options.json` (0600) and never sent to the browser, and the panel only works from your LAN (not through the tunnel). The NPM user needs **Proxy Hosts: Manage**, which includes deleting.

Remember each hostname still needs the tunnel route (a wildcard `*.example.com` route to NPM's HTTP port covers them all) and, ideally, a Cloudflare Access policy. `dev/mock-npm.js` is a fake NPM for trying this out without touching the real one.

### Docker socket proxy (optional, recommended if you expose the page)

Mounting `/var/run/docker.sock` is the single biggest privilege this container has. The Docker API is the host's control plane — anything that can talk to it can start a container with the whole filesystem mounted, so socket access is effectively root on the server. The `:ro` flag on the mount does **not** help: it makes the socket *file* read-only, and Docker ignores it for API calls.

A socket proxy is a tiny container that sits in front of the socket and only passes through the calls you allow. This app then talks to the proxy over the network instead of touching the socket, and the proxy refuses everything else — so even a flaw in this app (or in anything that could reach it) can't do more than list containers.

**What this app actually calls**, so you know what to allow:

| Call | When | Needs |
|---|---|---|
| `GET /containers/json?all=1` | every scan | `CONTAINERS=1` |
| `POST /containers/<id>/start` | only with `DOCKER_CONTROLS=true` | `POST=1`, `ALLOW_START=1` |
| `POST /containers/<id>/stop` | only with `DOCKER_CONTROLS=true` | `POST=1`, `ALLOW_STOP=1` |
| `POST /containers/<id>/restart` | only with `DOCKER_CONTROLS=true` | `POST=1`, `ALLOW_RESTARTS=1` |

Nothing else. No images, no exec, no volumes, no `/info`, no events.

**Set it up on Unraid**

1. **Add the proxy.** Apps → search **docker-socket-proxy** → install the *Tecnativa* one ([tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy)). If you'd rather add it by hand: Docker → Add Container, Repository `tecnativa/docker-socket-proxy`, Network `bridge`.
2. **Give it the socket and nothing else.** Path: `/var/run/docker.sock` → `/var/run/docker.sock`, mode `ro`.
3. **Set its variables.** Every one of them defaults to off, so you only turn on what you need:
   - `CONTAINERS` = `1`
   - Leave `POST` at `0` unless you want the start/stop/restart buttons. If you do want them, set `POST=1`, `ALLOW_START=1`, `ALLOW_STOP=1`, `ALLOW_RESTARTS=1`.
   - Leave everything else (`IMAGES`, `NETWORKS`, `VOLUMES`, `EXEC`, `INFO`, `SERVICES`, `TASKS`, `SWARM`, `NODES`, `PLUGINS`, `SYSTEM`, `AUTH`, `SECRETS`, `CONFIGS`, `DISTRIBUTION`, `SESSION`, `BUILD`, `COMMIT`) at `0`.
4. **Don't publish its port.** The proxy listens on 2375 inside the container. Delete the port mapping, or map it to `127.0.0.1` only. Anything that can reach port 2375 gets whatever you allowed above, with no password — the proxy has no authentication of its own, so an exposed 2375 is worse than the socket mount you were trying to avoid.
5. **Point this app at it.** On the unraid-home container:
   - **Remove** the `/var/run/docker.sock` path mapping entirely.
   - Set `DOCKER_HOST` = `tcp://docker-socket-proxy:2375` (use the proxy container's name; if name resolution doesn't work on your network, use `tcp://192.168.5.105:2375` with your server's IP and publish the port to that interface only).
6. **Restart both** and check unraid-home's log. You want `Found N containers`. If you see `Docker API 403` the proxy is refusing a call — turn on the matching variable from the table above. A 403 or 405 on a start/stop also shows up in the page as a hint.

**If you use a custom Docker network** for the two containers, they can reach each other by container name and the proxy's port never needs publishing at all. That is the tidiest setup.

**Trade-off:** the proxy is one more container to keep updated, and if it stops, the homepage shows no tiles (it degrades to an error message, it doesn't crash). The direct socket mount is simpler and is fine for a LAN-only page. Use the proxy if the page is reachable from the internet, or if you're uneasy about handing one more container root-equivalent access.

### What else is hardened

- **Response headers** on everything: a strict Content-Security-Policy (scripts only from the app itself, no framing, no plugins), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, Cross-Origin-Opener/Resource-Policy, a locked-down Permissions-Policy, `X-Robots-Tag: noindex`, and HSTS when you're on https.
- **Cross-site request protection**: changes must be `application/json`, come from the page's own origin, and the session cookie is SameSite=Lax. Requests that a browser marks as cross-site are refused. (Lax rather than Strict so that arriving from a Cloudflare Access login, or any link from another site, doesn't drop your session and send you back to the login page; the origin check and the JSON requirement are what actually stop cross-site writes.)
- **`ALLOWED_HOSTS`** (optional) — only answer to the host names you list; blocks DNS-rebinding tricks.
- **Connection limits**: header size and timeouts are capped, request bodies and uploads are size-limited (uploads are checked by their real file signature), and only generated file names can be read from `/config/backgrounds`.
- **Container**: the Unraid template adds `--security-opt=no-new-privileges`. If you want a read-only root filesystem too, add `--read-only --tmpfs /tmp` to Extra Parameters (the app only writes to `/config`).
- **Docker socket**: mounting it gives a container a lot of power even with `:ro` (that flag doesn't restrict the API). By default this app only calls `GET /containers/json`; with `DOCKER_CONTROLS=true` it also calls start / stop / restart. For belt-and-braces, run [tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy) with `CONTAINERS=1` and everything else off, and point `DOCKER_HOST` at it instead of mounting the socket.
- **Keep `/config` private.** It holds the password hash, the session signing key and the encrypted 2FA secret, all mode 600, and it is also where the optional `server-home.env` settings file is read from. Anyone who can **write** into that folder can turn the login off, so don't put the appdata share on an SMB/NFS export that allows guest or public writes. Unraid's default `appdata` share (export off, or private) is fine.
- **Don't** forward a router port straight to this app; use the tunnel. If you do, the app treats traffic from public addresses as remote (Remote URLs only, no edits), but you lose Cloudflare's protections.
- Keep the image updated; the build runs on every push, and Unraid's Docker tab shows when an update is ready.

## All settings

Almost every option is set on the **Settings page** (see above), which is where to change them. The Unraid template now lists only the few values the container needs before it can start: `DOCKER_HOST`, `TRUST_PROXY`, `PASSWORD`, and the mapped folders. Every other variable below still works if your container already has it, and the page's own value wins over it.

| Variable | Default | What it does |
|---|---|---|
| **General** | | |
| `TITLE` | `Server Home` | Page heading (also editable in Edit mode) |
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
| `REMOTE_LAN_LINKS` | `true` | Signed in over the internet: offer the Internet / Home network links switch |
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
| **Cloudflare** | | |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_TUNNEL_ID` | *(blank)* | Enables the Cloudflare helper |
| `CLOUDFLARE_ZONE_ID` | *(looked up)* | Zone, if the lookup by domain doesn't suit you |
| `CLOUDFLARE_SERVICE` | `http://<server>:8080` | Where the tunnel rule sends traffic (NPM's HTTP port) |
| `CLOUDFLARE_ACCESS_EMAILS` | *(blank)* | Emails allowed through the Access login (blank = skip Access) |

What lives where: **container variables** hold secrets and connections (above). **`/config/settings.json`** holds everything you arrange on the page (tiles, groups, pages, themes, layouts, Remote domain, chosen alert events). **`/config`** also holds `auth.json` (password hash), `session.key`, `totp.json`, `events.jsonl`, `backgrounds/` and `icons/`. Back up `/config` (Unraid's appdata backup does this).

## Updating and versions

- **Image update:** Docker tab → *Check for Updates* → *Update*. Your data is in `/config` and is untouched. (Building the image yourself: push to GitHub and wait for the Actions run to turn green first.)
- **Template changes do not reach existing containers.** Unraid keeps your saved copy of the template (`/boot/config/plugins/dockerMan/templates-user/`). New settings added by an update won't appear in the form; either add the variable by hand (*Add another Path, Port, Variable…*) or remove the saved template and add the container again from Community Applications (or the GitHub template), then re-enter your values. Settings made on the page are never affected.
- **Releases:** `git tag v1.0.0 && git push --tags` additionally publishes `:1.0.0` and `:1.0` images; pin to one of those if you don't want `latest`. Dependabot keeps the base image and workflow actions current.
- `npm test` runs an end-to-end suite (no dependencies) against mock Docker, NPM, Cloudflare and mail servers; CI runs it before every image build.

## Troubleshooting

- **Page says login required / I lost the password:** delete `/config/auth.json` and restart; a new password is printed in the log. Set `PASSWORD` to choose your own.
- **Lost the authenticator and recovery codes:** sign in with the password, or delete `/config/totp.json` and restart.
- **Locked out:** wait for the lockout (15 min by default), or sign in with the correct password, which still works.
- **Edit button missing:** you're reaching the page through a tunnel/proxy (edits are LAN-only) or `READ_ONLY=true`.
- **A container isn't shown:** it may be hidden (Edit mode → *Show*), or `ONLY_WITH_WEBUI=true` and it has no web UI.
- **Wrong link or port:** set the container's *WebUI* in its Unraid template, or edit the tile's link.
- **No update badges:** the update-status file isn't mapped, or its format differs on your Unraid version; the Monitoring panel in Edit mode says which.
- **Status dot red for an app that works:** the dot tests the *Remote URL* from this container; check the tunnel route, DNS and NPM host for that name.
- **Page keeps jumping in Edit mode:** make sure you're on the latest image (automatic refresh is off while editing).
- **Test alert fails with "Gmail refused the login":** Gmail never accepts your normal Google password here. Turn on 2-Step Verification, then create an app password at **[myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords)** and paste the 16-character code into `NOTIFY_SMTP_PASSWORD`. (That page only exists once 2-Step Verification is on, and a Workspace admin can disable it for managed accounts.)
- **Nginx Proxy Manager says "HTTP 405" or "HTTP 404":** `NPM_URL` is not pointing at NPM's admin API. It must be the address you open NPM's own admin page on — its port **81** inside the container, which Unraid templates usually publish as `:7818` — not the port NPM serves your proxied sites on (80/443) and not a hostname that goes back through the proxy. A 401 instead means the address is right and `NPM_USER` / `NPM_PASSWORD` are wrong.
- **Container log:** Docker tab → unraid-home → Logs shows failed logins, lockouts, NPM/Cloudflare changes and any settings warnings.

## Developing on a PC

Needs Node 18+. `npm test` runs the test suite. In one terminal `npm run mock` (fake Docker with sample Unraid containers), in another `npm run dev`, then open http://localhost:8080. On Windows, run these under WSL since the mock uses a unix socket.

**Project layout**

| Folder | What's in it |
|---|---|
| `src/` | The server: `server.js` (entry point) and its modules — settings (`options.js`, `envfile.js`), sign-in (`security.js`, `totp.js`, `qr.js`), alerts (`notify.js`, `smtp.js`), history (`analytics.js`, `events.js`), Cloudflare and NPM (`cloudflare.js`, `npm.js`), checks and stats (`uptime.js`, `updates.js`, `stats.js`, `summaries.js`) |
| `public/` | What the browser loads: `index.html`, `login.html`, the icon and manifest, and `sw.js` (the service worker has to sit at the top so it covers the whole site) |
| `public/js/` | The page's scripts, one per panel (`app.js` is the main one) |
| `public/css/` | `style.css` |
| `public/pwa/` | App icons for installing the page |
| `test/` | The end-to-end tests |
| `dev/` | Mock Docker, NPM, Cloudflare and mail servers used by the tests and `npm run dev` |
| `unraid/` | The Unraid template |

The image only contains `package.json`, `src/` and `public/`.

## Publishing to Docker Hub (optional)

The workflow always publishes to GitHub's registry (ghcr.io). To also publish the same image to [Docker Hub](https://hub.docker.com) (`docker.io/<you>/unraid-home`):

1. Create a Docker Hub account and, under *Account settings → Personal access tokens*, a token with **Read & Write** access.
2. In your GitHub repository go to *Settings → Secrets and variables → Actions → New repository secret* and add `DOCKERHUB_USERNAME` (your Docker Hub user name) and `DOCKERHUB_TOKEN` (the token).
3. Push to `main` (or a `v*` tag). The workflow detects the secrets and pushes `latest`, the commit and version tags to both registries. Without the secrets it only publishes to ghcr.io, as before.
4. Docker Hub creates the repository on the first push and makes it **public** by default; check it under *Repositories*. Optionally paste the README into the repository's description.
5. In the Unraid template use `<you>/unraid-home:latest` as the Repository (no `ghcr.io/` prefix). Docker Hub is Unraid's default registry, so it also shows up in Unraid's search. To list the app in Unraid's Community Apps store, submit the template through the [Community Applications process](https://forums.unraid.net/topic/38582-plug-in-community-applications/) (an Unraid forum account and a template repository are required).

Note: anonymous Docker Hub pulls are rate limited, which doesn't matter for a single server; ghcr.io has no such limit.
