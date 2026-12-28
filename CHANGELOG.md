# Changelog

Newest first, one section per release date, headed with the last version published that day. How things work is in the [guides](README.md#documentation).

## 1.22.2 — 2026-12-28

Fixed
- With **Only let these countries in** set, opening the page through Tailscale Serve or TSDProxy was refused. Your tailnet devices now reach the login.

## 1.22.1 — 2026-12-27

Added
- **Your own bookmark folders.** Make a folder such as Media under **Bookmarks → Folders and order** and choose what goes in it. The download and every browser with the extension follow it.
- **Folders you make in the browser are remembered.** Tick **Keep the order and folders I arrange in this browser** in the extension's settings; bookmarks you add yourself are then left alone too.

Changed
- Shorter README, changelog and template notes.

Fixed
- Groups set to **List** or **Compact** ignored some of the tile options. They now follow all of them.

**Update the bookmarks extension to 1.4.0 as well.** Firefox does it by itself within a day. For Chrome and Edge, unzip the new download over the old folder and press reload on the extension's card.

## 1.21.1 — 2026-12-22

Added
- **Open apps by** Home network, Tailnet or Internet, in one row at the top.
- **Tailnet links.** Apps using Unraid's **Use Tailscale** option or TSDProxy are found by themselves; enter your tailnet's name once in Settings.
- **Change password** under **Settings → Signing in and access**.
- **Select none / Select all** on the Proxies page.

Fixed
- The Proxies page ticked everything again after each action.

## 1.20.0 — 2026-12-21

Added
- **Move apps between pages:** **+ Add apps** on each group, or drag a tile onto a page's tab.
- **Theme → Tiles:** icon size and position, status, title, borders, shading and shadows, with twelve ready-made looks.
- **Containers window:** busiest apps, recent activity, disk space, and details for each app. Problems are pointed out under the stats.
- Tiles can show CPU, memory, network speed, ports and version. Each Docker detail can be turned off.

Changed
- The image runs on Node.js 26 with Alpine's latest security updates, and no longer includes npm.

Fixed
- A group added on a second page went to the first page.
- An empty page lost its tab outside Edit mode.

## 1.17.2 — 2026-12-10

Changed
- Each published version is now a GitHub release, and the Community Applications template comes from the newest one.

## 1.17.1 — 2026-11-30

Fixed
- When the homepage can't be reached, the page says so plainly and recovers by itself.

## 1.17.0 — 2026-11-29

Added
- **Your own bookmark order** in the Bookmarks window, used by the download and the extension.
- The extension (1.3.0) can keep the order you arrange in that browser instead.

## 1.16.0 — 2026-11-27

Added
- Bookmarks start with one to the homepage itself.
- The extension says when a newer version is waiting. In Firefox it updates itself.

Changed
- Proxy hosts you made yourself in Nginx Proxy Manager are matched to their container and used as its address.
- The homepage's own proxy host is recognised. **Add all missing** and **Remove all** leave it alone.

## 1.15.2 — 2026-11-26

Added
- **Bookmarks extension** for Chrome, Edge, Brave and Firefox: keeps a bookmarks folder up to date while you're at home.
- **Security overview** on the Visitors page: a checklist, current lockouts with **Unlock**, attackers, and sign-ins from the internet.
- Recent activity shows allowed access as well as blocked. Click an address to see who it belongs to.
- The version number at the bottom of the page.

Changed
- The README's details moved into guides in `docs/`.
- The internet guide says what you need when your Cloudflare tunnel already works.

## 1.11.0 — 2026-11-14

Added
- **Rename an app's address** on the Proxies page, such as `npm.example.com` instead of `nginxproxymanager.example.com`.

## 1.10.2 — 2026-10-22

Added
- **Browser bookmarks:** download every app as a bookmarks file.

Fixed
- Apps whose proxy host forwards to the container's name were left out of the internet view.

## 1.9.2 — 2026-10-20

Added
- **Proxies page** for Nginx Proxy Manager: create and remove hosts, **Add all missing**, **Remove all**, and **No proxy** and **Auto-create** for each app.
- The internet view only shows apps that really have a proxy host (`REMOTE_ONLY_PROXIED`).
- Signed in over the internet, you can switch to home-network links (`REMOTE_LAN_LINKS`).

Fixed
- Typing on the Settings page lost focus after every letter.

## 1.6.1 — 2026-10-19

**Read this before updating from 1.0**
- **Your home network no longer needs a login by default.** Anyone on it can see and change the page; the internet still always needs the login. `REQUIRE_LOGIN_LAN=true` brings the login back.
- **Settings moved to the Settings page.** Your existing variables are copied in, and from then on the page's values win over them.

Added
- **Settings page** with every option explained. The template keeps only what the container needs to start.
- **Visitors page:** page loads, sign-ins, blocked requests, scans, apps opened and app availability.
- Connection status for Nginx Proxy Manager and Cloudflare.
- Separate sign-in timeouts for home and the internet.
- A clock beside the page title.

Changed
- `READ_ONLY` now means you sign in before changing anything; signed in, you can always turn it off.

Fixed
- Turning on the page lock could lock you out of Settings.
- You couldn't reach the login page when your home network needed no login.
- Alert settings only took effect after a restart.

## 1.0.1 — 2026-10-18

The first stable release, followed by a security review (a self-review, not an independent audit).

Added
- Containers found automatically, as tiles with groups, pages, layouts, search and hover summaries.
- Ten themes and a theme editor.
- Login with lockouts, optional authenticator sign-in, country filtering, and a reduced view for the internet.
- Uptime, update badges, server stats, and alerts by ntfy, Gotify, Discord, webhook or email.
- Nginx Proxy Manager and Cloudflare setup help, and optional start / stop / restart buttons.

Fixed (security)
- `TRUST_PROXY=false` made internet visitors look like home-network ones. Proxied requests now always count as remote.
- Lockouts and the rate limit could be dodged by filling their tables, or by changing IPv6 address.
- Settings import only accepts JSON, and over-size uploads are cut off.
