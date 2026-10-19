# Changelog

## 1.0.0

First stable release.

- Container auto-discovery with tiles, groups, pages (tabs), pinned tiles, uploaded icons, layouts (grid, list, row, compact, columns, free-form), hover summaries, copy-link menu, search.
- Ten themes with light/dark and a full custom theme editor; settings export/import; installable as an app.
- Login with salted scrypt password, lockout and throttling, optional authenticator sign-in with recovery codes, country and host filtering, remote view for internet visitors.
- Status dots (Remote URL uptime), unhealthy marks, update badges, server stats strip, activity log.
- Alerts to ntfy, Gotify, Discord, a webhook or email, with selectable events.
- Automatic Remote URLs from one main domain; Nginx Proxy Manager sync (create-only); Cloudflare helper (wildcard DNS, tunnel rule, optional Access).
- Optional start / stop / restart buttons on tiles (LAN only, off by default: `DOCKER_CONTROLS=true`).
- End-to-end test suite, CI test job, versioned image tags, Dependabot.

## 1.0.1 — 2026-10-18

Security review of the whole codebase (self-review; still no independent audit).

Fixed
- `TRUST_PROXY=false` used to make tunnel / reverse-proxy traffic look like LAN traffic, which handed internet
  visitors edit rights, the stats strip and LAN addresses. Proxy headers now always mark a request as remote;
  only their *contents* depend on `TRUST_PROXY`. A warning is logged at start when it is off.
- Login lockouts and the request rate limit could be dodged by exhausting their lookup tables (20,000 / 50,000
  addresses). The tables now evict old entries instead of stopping tracking new ones.
- Lockouts now count per IPv6 /64 as well as per address, so one allocated block can't supply a fresh address
  for every guess.
- `/api/health` is now counted against the per-address rate limit (it is still reachable without a login).
- `POST /api/import` now requires `Content-Type: application/json`, like every other change.
- An over-size upload now stops the connection after the 413 instead of reading the rest of the body.

Docs
- New: setting up a Docker socket proxy, with the exact calls this app makes and the variables to allow.
- Note that write access to `/config` can turn the login off, so the appdata share must not be publicly writable.

## 1.1.0 — 2026-10-19

Added
- **Visitor history and dashboard.** Page loads, sign-ins, failed sign-ins, lockouts and every blocked
  request (country, host, rate limit, cross-site, remote edit) are recorded in `/config/analytics`: one
  plain JSONL file per day plus a small rolled-up `daily.json`. No database and no extra container.
- **Visitors panel** in Edit mode (home network only): tiles, a chart of page loads a day split between
  your network and the internet, a chart of failed sign-ins and blocked requests, top countries,
  busiest addresses and browsers, the most recent failures, a plain-numbers table and a CSV download.
- Settings: `ANALYTICS`, `ANALYTICS_DAYS`, `ANALYTICS_RAW_DAYS`, `ANALYTICS_IP_MODE` (`full`, `masked`
  or `none`). Full user-agent strings are never stored, only a family name.
- **Connection status** for Nginx Proxy Manager and Cloudflare: whether this container can reach and sign
  in to them right now, how many proxy hosts exist, and whether the tunnel is healthy and connected.
  Shown on the Visitors page and in each service's own panel; cached for a minute, home network only.
- A **Visitors** button in the header on your home network, so the dashboard opens without entering Edit mode.
- Links straight to Google's app-password page wherever an app password is mentioned.

Changed
- The login page says to fill in the password *or* a code, and typing in one box clears the other.

## 1.2.0 — 2026-10-19

Added to the visitor history, all of it writing only on events that are already rare:
- **Scans**: requests for paths this app doesn't have are recorded, with a most-probed-paths list, so you
  can see what bots are trying. Routine 404s (favicon, robots.txt, deleted icons) are ignored.
- **Apps opened**: which tiles get clicked, sent as a small background beacon on click. Opens from the
  remote view count; the dashboard itself stays on the LAN.
- **App availability**: each Remote URL check moves a per-app counter and only state changes are logged,
  giving uptime percentage, missed checks and outage counts per app over the chosen range.
- **Sign-in method**: password, authenticator or recovery code, shown on the Sign-ins tile.
- The numbers table and CSV export gained "opened" and "scans" columns.

## 1.2.1 — 2026-10-19

Fixed
- An Nginx Proxy Manager login that answers 404 or 405 now says what is actually wrong (NPM_URL pointing at
  the proxy port instead of NPM's admin page) rather than just "login failed: HTTP 405".
- NPM_URL is now described the same way everywhere — the Unraid template, the settings file, the panel on
  the page and the README all say it is NPM's own admin address (port 81, usually :7818), not the port NPM
  serves proxied sites on. That mix-up was the cause of the 405.
