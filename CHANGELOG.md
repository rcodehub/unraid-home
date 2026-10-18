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
