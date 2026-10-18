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
