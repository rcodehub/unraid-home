# Status, alerts and visitor history

## Status, updates and stats
- A coloured dot on a tile shows whether its **Remote URL** answers over the internet (checked every `UPTIME_MINUTES`, default 5; a single miss is held back so blips don't alert). A red/amber mark shows an unhealthy container. Turn off with `UPTIME_CHECKS=false`.
- **Update badges** use Unraid's own update check. Map `/var/lib/docker/unraid-update-status.json` to `/unraid-update-status.json` (read-only; the template has it). This file format is read from Unraid's current behaviour and may differ on your version; the Monitoring panel in Edit mode says whether it was understood.
- The **stats strip** (CPU, memory, load, temperature, uptime, disks) reads `/proc` and `/sys`. For disks, map `/mnt/user` and `/mnt/cache` read-only (or set `STATS_DISKS="Array=/mnt/user,Cache=/mnt/cache"`). `SHOW_STATS=false` hides it.

## Alerts
Set one or more of `NOTIFY_NTFY_URL`, `NOTIFY_GOTIFY_URL` + `NOTIFY_GOTIFY_TOKEN`, `NOTIFY_DISCORD_WEBHOOK`, `NOTIFY_WEBHOOK_URL` (a JSON POST), or email (below) and a **Security** panel appears in Edit mode. Tick which events should alert you: lockouts, sign-ins from a new country, password / two-factor changes, recovery-code use, blocked edits, geo blocks, an app going down or coming back, a container stopping, an update being available, proxy hosts or Cloudflare records being created. Settings → Alerts has a **Send test** button for each channel on its own, so you can check email without firing every other channel too. Alerts are de-duplicated and capped (30 per hour) so a bot can't flood your phone. `NOTIFY_EVENTS` sets the starting selection.

**Email**: set `NOTIFY_SMTP_HOST`, `NOTIFY_EMAIL_TO` (one or more addresses, comma-separated), and normally `NOTIFY_SMTP_USER` / `NOTIFY_SMTP_PASSWORD` and `NOTIFY_EMAIL_FROM`. `NOTIFY_SMTP_PORT` defaults to 587 with STARTTLS; use 465 for implicit TLS, or `NOTIFY_SMTP_SECURITY=none` for a plain local relay on port 25. **Gmail requires an app-specific password.** Gmail won't accept your normal Google password for this. Turn on 2-Step Verification for the account, then create an app password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) (Google Account → Security → 2-Step Verification → App passwords), and use that 16-character password as `NOTIFY_SMTP_PASSWORD`. Settings: `NOTIFY_SMTP_HOST=smtp.gmail.com`, `NOTIFY_SMTP_PORT=587`, `NOTIFY_SMTP_USER=you@gmail.com`, `NOTIFY_EMAIL_TO=you@gmail.com`. If you see "Gmail refused the login" when you send a test alert, it's this. Other providers with 2-step verification (Outlook/Microsoft 365, Yahoo, iCloud) have the same requirement; your provider's help page calls it an "app password". Google Workspace accounts may also need an admin to allow app passwords. `NOTIFY_SMTP_INSECURE_TLS=true` accepts a self-signed server certificate. The password is kept in the container's settings.

## Visitor history (the Visitors panel)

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
- **Recent activity**: the event log, newest first, 50 at a time with **Load more** to go back through the whole recorded history (`ANALYTICS_RAW_DAYS`). Show **Blocked & failed** (wrong passwords, lockouts, blocked requests, scans), **Allowed** (page loads, sign-ins and sign-outs, apps opened) or **Everything**, and tick *Only from the internet* to leave out your own home-network traffic. Each line has the time, address, country, and what happened (the path, how someone signed in, their browser).
- **Click any address** (here, in busiest addresses, or in the Activity log) for a popup about it: who it is registered to — network name, owner, address range, country, registry, registration dates and the abuse contact, looked up through [RDAP](https://about.rdap.org/) (the modern WHOIS) via rdap.org — its reverse DNS name, and everything this server recorded from it (first and last seen, countries, what it did, which paths it scanned, its latest events). Buttons open the address on whois.com, AbuseIPDB, ipinfo.io, Shodan and Hurricane Electric's BGP toolkit in a new tab. Addresses on your own network are never looked up anywhere, and answers are kept for a day.
- **Show numbers** turns the charts into a plain table, and **Download CSV** saves one row per day.

**Security overview.** At the top of the Visitors page, a **Security** section gives the overall picture:

- **A checklist** of how the page is protected, problems first: whether the login is on, the authenticator app, whether changes are home-network only, the lockout rules, how long internet sign-ins last, the home-network login, the country filter, Cloudflare Access, Docker access, alerts, the visitor history and the host-name allow-list. Each item says what it means and where to change it; things already in place fold into one line. Some advice only appears once the page looks reachable from the internet (a main domain is set, or internet visits were recorded).
- **Locked out right now**: every address the login has locked out, until when, with an **Unlock** button to let one try again early (logged in the activity log).
- For today, 7 or 30 days: wrong passwords and lockouts, blocked requests, scans, how many different addresses attacked and from which countries, and sign-ins from the internet.
- **Sign-ins from the internet**: every address that signed in from outside, how (password, authenticator or recovery code) and when, so you can check you recognise them.
- **Most active attackers**: the addresses with the most wrong passwords, lockouts, blocked requests and scans.

**Getting there.** On your home network a **Visitors** button sits next to **Edit** in the header, so you can open the dashboard without going into Edit mode; it is also a panel inside Edit mode. The button never appears over the internet.

**The files**, both plain text you can read, grep or delete:

| File | What it holds | Kept for |
|---|---|---|
| `/config/analytics/YYYY-MM-DD.jsonl` | One JSON object per line: every event of that day with its time, address, country and reason | `ANALYTICS_RAW_DAYS` (30) |
| `/config/analytics/daily.json` | One small rolled-up row per day: totals, countries, busiest addresses, browsers | `ANALYTICS_DAYS` (365) |

Writes are buffered, so a burst of traffic is a handful of disk writes rather than one per hit, and each day file is capped so a long scan can't fill your disk. The rolled-up file is what the year view reads, so a year of history costs well under a megabyte. If the container is killed outright, the current day is rebuilt from its raw log at the next start.

**Addresses and privacy.** `ANALYTICS_IP_MODE=full` (the default) records each visitor's address, which is what you want for spotting an attacker on your own server. `masked` drops the last part of the address (`203.0.113.77` → `203.0.113.0`), and `none` records no addresses at all. The dashboard is never shown over the internet, only from your LAN, and the full user-agent string is never stored — only a family name such as "Chrome on Windows" or "bot".

**Turning it off.** `ANALYTICS=false` records nothing and creates no files. The shorter **Activity log** under Security is separate and stays either way.

## Connection status

If Nginx Proxy Manager or the Cloudflare settings are filled in, a **Connections** panel at the top of the Visitors page (and a line in each of their own Edit-mode panels) says whether this container can actually reach them right now:

- **Nginx Proxy Manager** — signs in with `NPM_USER` / `NPM_PASSWORD` and counts your proxy hosts. "Signed in to http://192.168.5.105:7818 · 14 proxy hosts" means the address, the login and the user's permissions are all right. A failure names which of those went wrong.
- **Cloudflare** — looks up `CLOUDFLARE_TUNNEL_ID` with your API token. "Tunnel “home” is healthy, 4 connections" means the token works, the account and tunnel ids match, and cloudflared is connected. The chip turns red if the tunnel is `degraded`, `down` or `inactive`, which is usually cloudflared being stopped on the server.

Each check is a real call to someone else's API, so results are cached for a minute; **Check again** forces a fresh one. Checks only run from your home network, never through the tunnel.
