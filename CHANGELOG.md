# Changelog

Newest first. Changes are grouped by release date: each heading names the last version published that day, and lists the versions it covers.

## 1.22.0 — 2026-12-27

Added
- **Your own bookmark folders.** In the Bookmarks window, **Folders and order** (it was "Arrange the order") now has **+ New folder**: name it, such as Media, and tick what goes in it. You can also drag a bookmark onto a folder, or pick the folder from the menu beside it, and folders can be moved like bookmarks. They are kept on the server, so the download and every browser with the extension have the same ones.
  - With **A sub-folder for each group** on, an app in one of your folders goes there instead of in its group's. A folder with the same name as a group holds both.
  - With home-network and internet addresses side by side, your folders are in each.
- **Folders you make in the browser are remembered** (extension 1.4.0). **Keep the order I arrange in this browser** is now **Keep the order and folders I arrange in this browser**: make folders inside the synced folder and drag bookmarks into them, and they stay there. Bookmarks of your own that you add are left alone too. An app that disappears for a while comes back to the folder you had it in.

To get the folders, update the extension to 1.4.0 as well: Firefox does it by itself within a day; for Chrome and Edge, unzip the new download over the old folder and press reload on the extension's card.

## 1.21.1 — 2026-12-22

Covers 1.21.0 and 1.21.1.

Added
- **Tailnet links.** If you use Tailscale, **Open apps by → Tailnet** at the top changes every tile to its tailnet address and lists only the apps that have one. Apps that use Unraid's **Use Tailscale** option or **TSDProxy** are found by themselves, with whatever host name you gave them; you enter your tailnet's name once (**Settings → Reaching apps from the internet → Tailnet name**).
  - Opened over your tailnet, the page starts on Tailnet links. Your choice is remembered separately for home, tailnet and internet.
  - Each tile has a **Tailnet URL** for anything set up another way, or to correct a name. Enter `-` to leave an app out.
  - Over the internet, tailnet addresses are only shown after signing in with the password, like home-network ones. Without Tailscale nothing changes, and **Offer tailnet links** turns it off.
- **One clear switch for links.** **Open apps by** has its own row with Home network, Tailnet and Internet, how many apps each has, and where those links work. **Internet** is now there at home too, to try your public addresses or copy one; turn that off with **At home: offer internet links**. The row only appears when there is something to choose.
- **Select none on the Proxies page.** One button unticks every missing app, so you can pick just the few you want; with nothing ticked it becomes **Select all**.
- **Change password in Settings.** **Settings → Signing in and access** now has a **Change password** button. If you aren't signed in (your home network doesn't ask), it sends you to sign in first and then opens the form. If the password is set in the Unraid template, it says so. The **Password** button in Edit mode is still there.

Fixed
- The Proxies page ticked everything again after each action, such as No proxy or Rename on one app. It now keeps your ticks. The homepage's own host is no longer ticked to begin with.

## 1.20.0 — 2026-12-21

Covers 1.17.3, 1.18.0, 1.19.0 and 1.20.0.

Added
- **Move apps between pages easily.** In Edit mode every group has **+ Add apps**: tick any apps, from any group on any page, and move them in together. You can also drag a tile onto another page's tab and choose the group there.
- **Choose how your tiles look.** **Theme** has a new **Tiles** tab. Start from one of twelve ready-made looks (Classic, Large icons, Stacked, Launcher, Showcase, Icons only, Status strip, Outline, Tinted, Status colours, Raised, Glow), then adjust it while the page changes in front of you:
  - **Icons** from 24 to 128 px, with a rounded, round or square backing or none, beside the text or above it.
  - **Status** on the right, in the corner, on the icon, before the title, on its own line above the title or at the bottom, or as a coloured edge. It can be a dot, or say *Running*, *Stopped* or *Unhealthy*, or how long the app has been up.
  - **Text**: title size, long titles over two or three lines instead of cut off, and the title or description line can be turned off.
  - **Tiles**: a card, an outline or no box, and how wide they are.
  - **Border**: thickness, a solid, dashed, dotted or double line, and its colour: the theme's, the accent, high contrast, one you pick, or by status (green, amber, red).
  - **Shading and shadow**: an even tint or one that fades out, in the accent, grey, a colour you pick or by status, as strong as you like; and a soft, strong, raised or glowing shadow, or none.

  It is separate from the colour theme, so switching theme keeps it. Nothing changes until you pick something.

- **More from Docker, when you want it.** Click **Containers** at the top for a window that shows which apps use the most CPU, memory and network, what started, stopped, crashed or was updated lately, and how much disk space Docker takes. Click an app there for its image, version, ports, folders and restarts, and its log if you turn that on.
  - A line under the stats **points out problems**: an app that is unhealthy, crashed, ran out of memory or keeps restarting. When all is well there is nothing to see, and **Ignore** hides one until it happens again.
  - Tiles can **also show** CPU and memory, network speed, ports and the version, each with its own tick under **Theme → Tiles**. All off to begin with.
  - Every part can be turned off under **Settings → Docker details**. It only reads from Docker, never shows environment variables, and never appears over the internet. With a Docker socket proxy, activity needs `EVENTS=1` and disk space `SYSTEM=1`.

Fixed
- **New groups land on the page you're on.** A group added while looking at a second page went to the first page instead. The same happened when you typed a new group name while editing a tile. Adding a page now also takes you to it.
- **An empty page keeps its tab.** A new page with nothing on it disappeared from the top of the page after pressing Done. It now stays, and says that it is empty. Over the internet, empty pages are still left out.

Changed
- **A leaner, more up-to-date image.** The container now runs on Node.js 26 (the current long-term-support line, up from 22), installs Alpine's latest security updates when it's built, and no longer includes npm and npx. The homepage never used them (it has no add-on packages), but they made up much of what vulnerability scanners such as Docker Scout reported for the image. Nothing changes in how the homepage works.

## 1.17.2 — 2026-12-10

Changed
- **Each published version is a GitHub release.** Every publish now appears on the repository's Releases page (tagged `build-<number>`, with these notes), and the Community Applications template is taken from the newest release instead of being pushed there with a token. Nothing changes in the app itself.

## 1.17.1 — 2026-11-30

Fixed
- **Dropped requests explain themselves and recover.** When a request got no answer at all, the page showed the browser's own wording (in Firefox: "NetworkError when attempting to fetch resource"). It now says the homepage couldn't be reached, perhaps because it was restarting, the connection dropped, or a browser extension blocked the request. The Visitors page's Recent activity and Security sections used to keep that error until you reloaded the page; they now have a **Try again** button and reload by themselves as soon as the homepage answers again. The warning at the top of the page also clears on the first refresh that gets through (before, it could stay up when nothing else had changed).

## 1.17.0 — 2026-11-29

Added
- **Your own bookmark order.** Bookmarks were always A to Z. The Bookmarks window now has **Arrange the order**: drag a bookmark by its handle or use ↑ and ↓ (to put Unraid at the top, say). The order is saved on the server and used by the downloaded file and by every browser with the extension; apps added later go after the ones you've placed, and **Back to A to Z** clears it. With a sub-folder per group, bookmarks move within their group. `GET /api/bookmarks` now sends `order` (and the homepage's own bookmark has the id `@home`); `PUT /api/bookmarks/order` changes it, from the home network only. Over the internet the order never names hidden apps.
- **Keep the order you arrange in the browser** (bookmarks extension 1.3.0). A new option in the extension's settings, per browser: on, the sync stops putting bookmarks back in order, so you can drag them anywhere within the folder; it still adds new apps (at the end), renames, updates addresses and removes deleted ones. Off (the default), the folder follows the homepage's order.

## 1.16.0 — 2026-11-27

Added
- **A bookmark to the homepage itself.** The bookmarks file and the bookmarks extension (now 1.2.0) both put the dashboard first in the folder, named after the page title, above the apps and group folders (and at the top of each sub-folder with both kinds of address). Its tile stays off (`SHOW_SELF`); with the tile on, it's listed once, as an app. `GET /api/bookmarks` sends it as the first item, with `"dashboard": true`.
- **Extension update notices.** When your homepage carries a newer extension than the one installed, the extension's toolbar button shows a blue **↑** and its window says how to update, with a download button. Each sync also reports the installed version, so the link at the bottom of the dashboard reads *Bookmarks extension 1.x: update available* when a browser on your network is behind, and the Bookmarks window says how to update it. `GET /api/bookmarks` now includes the homepage's extension version and download paths.
- **Firefox updates the extension by itself.** Its manifest names an update file, and the release workflow publishes `updates.json` (with the `.xpi`'s checksum) next to it, so an installed copy picks up a new version within a day, unsigned as it is.

Changed
- **Proxy hosts you made yourself are picked up.** The Proxies page now works out which container each host forwards to, from its forward address and port (the container's name, the container's own address, or the server's address and a port the container publishes), instead of only going by the host's name. A host under a name of your own that forwards to an app whose own address has no host becomes that app's address, used by tiles, bookmarks, the internet view and the uptime checks, and automatic creation no longer makes a second one. The others are listed as **other address** for their container (including containers with no web address) instead of "no container uses this address"; only hosts that lead to no container at all are still listed that way.
- **The homepage on the Proxies page.** Its own container is now listed there, marked *this homepage*. A proxy host that forwards to it counts as its host whatever its name (`home.example.com`, say), so it's no longer offered for removal as one "no container uses", and its address becomes the dashboard's internet bookmark. Automatic creation and **Add all missing** never create a host for it (its own **Create** can), and **Remove all** leaves its host alone.

## 1.15.2 — 2026-11-26

*Versions 1.12.0 to 1.15.2: a browser extension that keeps your bookmarks up to date, a security overview, and address lookups.*

Added
- **Bookmarks extension** (*Unraid Home Bookmarks*, extension 1.1.1) for **Chrome, Edge and Brave** (`.zip`) and **Firefox** (`.xpi`). It keeps a bookmarks folder in step with the homepage: new apps added, renamed or re-addressed ones updated, removed ones deleted, on a timer and when the browser starts. Same choices as the bookmarks file, plus where the folder goes. It only works on your home network; away from home, or if the homepage lists nothing, it leaves the folder alone, and it only ever touches its own folder, editing in place so the browser's own sync carries changes to your other devices. The Firefox version is unsigned: it installs for good in Firefox Developer Edition, Nightly or ESR (and LibreWolf, Waterfox) with `xpinstall.signatures.required` set to false, and temporarily in any Firefox from `about:debugging`.
- **Extension downloads:** the extension is in the image. The page's *Bookmarks extension* link (at the bottom) gives the right file for your browser, and the Bookmarks window offers both with install steps. A GitHub workflow publishes both on the `bookmarks-extension` release, linked from the README. `GET /api/bookmarks` is the read-only list the extension reads (home network only).
- **Security overview** at the top of the Visitors page: a checklist of how the page is protected (login, authenticator, home-only changes, lockout rules, sign-in timeouts, country filter, Cloudflare Access, Docker access, alerts and more), problems first, each saying where to change it; the addresses locked out right now, with **Unlock**; and for today, 7 or 30 days the wrong passwords, lockouts, blocked requests, scans, attacking addresses and countries, every sign-in from the internet (to check you recognise them) and the most active attackers.
- **Recent activity** shows allowed access as well as blocked: *Blocked & failed* (now including scans), *Allowed* (page loads, sign-ins, sign-outs, apps opened) or *Everything*, optionally only from the internet, 50 at a time with **Load more** back through the whole recorded history.
- **Address details:** click any address on the Visitors page or in the Activity log for who it is registered to (network, owner, range, country, registry, dates, abuse contact; RDAP via rdap.org), its reverse DNS, and everything the visitor history recorded from it. Links open it on whois.com, AbuseIPDB, ipinfo.io, Shodan and bgp.he.net. Home network only; your own network's addresses are never looked up; answers are cached for a day.
- **Version number** at the bottom of the page (home network only), linking to this changelog.

Changed
- The README is short again, with the details moved into guides in `docs/`, and it says the app is in Community Applications.
- **Clearer about what's needed when Cloudflare already works.** The internet guide starts with what matters if a tunnel and Nginx Proxy Manager already get traffic to your apps (the main domain, and NPM's login for the Proxies page; none of the Cloudflare settings), and two things to check once. The Cloudflare settings, the Cloudflare panel and the README say they are optional and only for a new setup or the tunnel-health line, which needs just a *Cloudflare Tunnel: Read* token.

Fixed
- The Firefox extension couldn't reach a homepage on a plain `http://` address, because Firefox's Manifest V3 extensions upgrade every request to `https://`. Its manifest now turns that off, and the error names the address it tried and whether it timed out.

## 1.11.0 — 2026-11-14

Added
- **Rename an app's address** on the Proxies page: `npm.example.com` instead of `nginxproxymanager.example.com`, without renaming the container. If the app already has a proxy host, NPM's host is renamed with it (only its address changes; untick that to leave the old host alone, listed as having no container). Names another app or another NPM host already uses are refused, and a blank name goes back to the container's name. Tiles, bookmarks, the internet view and automatic creation follow the new name. This is the one edit the page ever makes to an existing host, and only when you ask. Renames can be sent as alerts (*An app gets a new internet address*).

## 1.10.2 — 2026-10-22

*Versions 1.10.0 to 1.10.2.*

Added
- **Browser bookmarks:** a **Bookmarks** link beside the clock opens a small window that downloads every app as a bookmarks file Chrome, Edge, Firefox and Safari can import, inside one folder ("Server" unless you rename it). Choose home-network addresses, internet addresses (only apps really reachable from the internet) or both in two sub-folders, a sub-folder per group, and whether hidden apps are included. Each choice shows how many links it gives, and when one gives none the window says why and what to do. It works on the internet view too when signed in. Choices are remembered in your browser.

Fixed
- **Internet addresses could be left out even though they worked.** NPM hosts set up the usual Unraid way, forwarding to the container's name and internal port (`sonarr:8989`), were treated as pointing elsewhere, so the internet view hid those apps and the Proxies page listed them under *Points elsewhere*. A host for an app's address now counts as working wherever it forwards, and one forwarding to the app's container name shows *In place*.
- Right after creating or removing a proxy host, the internet view could use NPM's old host list for up to a minute; it now waits briefly for the fresh one.

## 1.9.2 — 2026-10-20

*Versions 1.6.2 to 1.9.2: full control of Nginx Proxy Manager proxy hosts from the dashboard, and a smarter internet view.*

Added
- **A Proxies page**, opened from a button at the top (home network, once Nginx Proxy Manager is set up). It checks NPM as it opens and lists every app's address, where it forwards and what NPM has, with filters: *Needs attention* (hosts that keep a hidden or "no proxy" app reachable, or that belong to no container), *Missing*, *In place*, *No proxy*, *Points elsewhere* and *Duplicate address*. It opens on *Needs attention* when there is something there.
- **Remove** deletes a proxy host from NPM after a confirmation, for a host that answers for an app's address or one under your main domain that no container uses. A host that sends the traffic somewhere else is never changed automatically, and removing it asks a second time, saying what stops being reachable. A row says when its host also answers for other addresses.
- **Add all missing** and **Remove all**, both asking first and naming every address. Add all skips hidden and no-proxy apps; Remove all includes hosts that point elsewhere.
- **No proxy** per app: nothing ever creates a host for it, not even Add all. **Allow proxy** undoes it.
- **Auto-create** per app: untick it and automatic creation never makes that app's host, while Create and Add all still can. Removing a host unticks it, so the timer can't put the host back. Kept as `"autoProxy": false` in `settings.json`.
- Hidden apps are listed too, and one that still has a proxy host (so is still reachable from the internet) is flagged *reachable*. Hosts under your main domain that no container uses are listed as *no container*.
- `NPM_AUTO_SCOPE`: automatic creation covers **only containers added from now on** (default) or **every app with a web page**. Automatic creation (still off by default), its scope and its interval can be changed right on the Proxies page and apply without a restart.
- **Check again** refreshes the connection line too, shows a *Last checked* time with what it found, and pops up the same summary. It always asks NPM directly and never creates anything.
- A *Proxy hosts are removed* alert event.
- **The internet view only shows apps that really answer.** With NPM set up, an address made from the main domain only appears to internet visitors when NPM has a proxy host for it; an address typed in by hand (or set by a label) always appears. NPM's host list is read at most once a minute and straight after any change on the Proxies page, and kept if NPM can't be reached. `REMOTE_ONLY_PROXIED` (on by default) turns it off.
- **Home-network links on the internet view.** Signed in over the internet, a *Links: Internet / Home network* switch lists your apps by their LAN addresses, including ones with no proxy host. It starts there when your public address matches the server's, remembers your choice per browser, and grants nothing else (no Edit, no Settings). Tiles on the internet view show the address they open. Nobody who isn't signed in ever receives a LAN address. `REMOTE_LAN_LINKS` (on by default) turns it off.

Changed
- Proxies, Settings and Visitors can be switched between directly from the header; the open page's button reads *Apps* to go back. Edit mode keeps a short card that opens the Proxies page.

Fixed
- Typing in a box on the Settings page lost focus after every letter; typing now only updates what depends on it.
- The template's icon and the Unraid tile's icon pointed at the `master` branch of Unraid-CA-Apps while the template points at `main`. Both use `main`.

## 1.6.1 — 2026-10-19

*Versions 1.1.0 to 1.6.1.*

Read this before updating
- **Your home network no longer needs a login by default.** Anyone who can reach the page on your LAN sees it and can change it; the internet still always needs the login. Set `REQUIRE_LOGIN_LAN=true` (Settings → Signing in and access) to keep the old behaviour.
- **Settings now live on the Settings page.** The Unraid template keeps only what the container needs before it can start (see Changed). Existing containers keep their variables, and the page's own values win over them.

Added
- **A Settings page** (home network only): every option the container has, grouped by what it does, each with a plain-English label and an explanation, advanced options behind a toggle. Values are kept in `/config/options.json` and win over the container's variables; **Reset** hands one back to the variable or the default. On the first start, every variable the template sets is copied in, so the page opens with the configuration you already have. Most settings apply on the next request; the few read at start are marked *needs a restart*. Secrets are stored 0600 and never sent to the browser. Adding a future setting is one entry in `options.js`.
- **Visitor history and the Visitors page**, kept as plain files in `/config/analytics` (one JSONL file per day plus a small rolled-up `daily.json`; no database). It records page loads, sign-ins (and whether by password, authenticator or recovery code), failed sign-ins, lockouts, every blocked request (country, host, rate limit, cross-site, remote edit), **scans** (requests for paths that don't exist, with a most-probed list; routine 404s like the favicon are ignored), **apps opened** (a small beacon on click) and **app availability** (uptime, missed checks and outages per app from the Remote URL checks). The page shows tiles, charts of page loads and of failures and blocks, top countries, busiest addresses, browsers, the most recent failures, a numbers table and a CSV download. Settings: `ANALYTICS`, `ANALYTICS_DAYS`, `ANALYTICS_RAW_DAYS`, `ANALYTICS_IP_MODE` (`full`, `masked`, `none`); full user-agent strings are never stored. A **Visitors** button in the header opens it without entering Edit mode.
- **Connection status** for Nginx Proxy Manager and Cloudflare: whether this container can reach and sign in to them right now, how many proxy hosts exist, and whether the tunnel is healthy. Cached for a minute, home network only.
- **Separate sign-in timeouts** for your home network and the internet, in minutes, 0 meaning never: `SESSION_TIMEOUT_LAN` (default 0) and `SESSION_TIMEOUT_REMOTE` (default 30). Both are idle timeouts, judged per request from where that request comes from, so a session started at home isn't an unlimited session for someone using the cookie from the internet. A *sign-in rules are changed* alert event.
- **A clock** beside the page title: digital, analog or both; an analog face with ticks, numbers or nothing; 12- or 24-hour; seconds on or off; a short, long, numeric or no date. It shows the viewer's own time. Settings: `CLOCK`, `CLOCK_FACE`, `CLOCK_24H`, `CLOCK_SECONDS`, `CLOCK_DATE`.
- Each alert channel has its own **Send test** button on the Settings page (email listed first), enabled once that channel is saved.
- Links straight to Google's app-password page wherever an app password is mentioned.

Changed
- The Unraid template lists only the Docker address (`DOCKER_HOST`), `TRUST_PROXY`, the password and the mapped folders. Those, plus `STATS_DISKS`, `UPDATE_STATUS_FILE` and `TEMPLATES_DIR`, are *Unraid template only*: shown read-only on the Settings page, and changing one there is refused with a pointer to the template. Everything else is set on the page; a new install starts with the defaults. Unraid keeps your saved copy of the template, so an existing container keeps its old list of variables, which is harmless.
- The page lock (`READ_ONLY`) is now "Require signing in before anything can be changed": a signed-in visitor can always edit and can always turn it off again, it has no effect while the login is off (and the page refuses to set it then), and a locked page says "Locked — sign in to make changes" instead of silently hiding Edit.
- Session cookies are `SameSite=Lax` instead of `Strict`, so arriving from a Cloudflare Access login (or any link from another site) no longer drops the session. Cross-site writes are still refused by the origin check and the JSON requirement.
- Signing in deliberately takes priority over any bypass, so you can change the password or set up an authenticator on a network that needs no login.
- The login page says to fill in the password *or* a code, and typing in one box clears the other.
- `SESSION_HOURS` still works if set, and then decides both timeouts; `MAX_SESSION_DAYS` caps only sessions that have a timeout. The optional `/config/server-home.env` file still works and accepts every option.
- Project files are organised into folders: the server in `src/`, the page's scripts in `public/js/`, its stylesheet in `public/css/`. Nothing changes for an installed container; the image starts with `node src/server.js`.
- The container icon in both Unraid templates points at the Unraid-CA-Apps repository.

Fixed
- Turning on the page lock from the Settings page blocked the Settings page too, and changing `READ_ONLY` in the template couldn't undo it, since page settings win: a possible lock-out (see Changed).
- The login page bounced you straight back when your home network needed no login, so the password, the authenticator and the unlock were unreachable on a default setup. It now shows the form unless you are signed in.
- Alert settings saved on the Settings page only took effect after a restart; they now apply straight away.
- An Nginx Proxy Manager login answering 404 or 405 now says what is actually wrong (`NPM_URL` pointing at the proxy port instead of NPM's admin page, port 81, usually :7818), and `NPM_URL` is described that way everywhere.
- Someone not signed in asking for a file inside a folder (like `/js/app.js`) was caught in a redirect loop; the redirect now climbs out of the folder (`../login`) and still works behind a proxy under a sub-path.
- A long value on a template-only setting wraps instead of running off the page on a phone.

## 1.0.1 — 2026-10-18

*Versions 1.0.0 and 1.0.1: the first stable release, then a security review of the whole codebase (a self-review, not an independent audit).*

Added
- Container auto-discovery with tiles, groups, pages (tabs), pinned tiles, uploaded icons, layouts (grid, list, row, compact, columns, free-form), hover summaries, a copy-link menu and search.
- Ten themes with light/dark and a full custom theme editor; settings export/import; installable as an app.
- Login with a salted scrypt password, lockout and throttling, optional authenticator sign-in with recovery codes, country and host filtering, and a reduced remote view for internet visitors.
- Status dots (Remote URL uptime), unhealthy marks, update badges, a server stats strip and an activity log.
- Alerts to ntfy, Gotify, Discord, a webhook or email, with selectable events.
- Automatic Remote URLs from one main domain; Nginx Proxy Manager sync (create-only); a Cloudflare helper (wildcard DNS, tunnel rule, optional Access).
- Optional start / stop / restart buttons on tiles (home network only, off by default: `DOCKER_CONTROLS=true`).
- An end-to-end test suite, a CI test job, versioned image tags and Dependabot.
- Docs on setting up a Docker socket proxy, with the exact calls this app makes and the variables to allow, and a note that write access to `/config` can turn the login off, so the appdata share must not be publicly writable.

Fixed (security review)
- `TRUST_PROXY=false` made tunnel and reverse-proxy traffic look like home-network traffic, which handed internet visitors edit rights, the stats strip and LAN addresses. Proxy headers now always mark a request as remote; only their *contents* depend on `TRUST_PROXY`, and a warning is logged at start when it is off.
- Login lockouts and the request rate limit could be dodged by exhausting their lookup tables. The tables now evict old entries instead of stopping tracking new ones.
- Lockouts count per IPv6 /64 as well as per address, so one allocated block can't supply a fresh address for every guess.
- `/api/health` counts against the per-address rate limit (it is still reachable without a login).
- `POST /api/import` requires `Content-Type: application/json`, like every other change.
- An over-size upload stops the connection after the 413 instead of reading the rest of the body.
