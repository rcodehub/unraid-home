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

## 1.3.0 — 2026-10-19

Changed — read this before updating
- **Your home network no longer needs a login by default.** Anyone who can reach the page on your LAN sees
  it and can change it. The internet still always needs the login. Set `REQUIRE_LOGIN_LAN=true`, or tick
  "Ask for the login on my home network too" in Edit mode > Security, to keep the old behaviour.
- Session cookies are now `SameSite=Lax` instead of `Strict`. Strict meant that arriving from a Cloudflare
  Access login (or any link from another site) dropped the session and sent you back to the login page.
  Cross-site writes are still refused by the origin check and the application/json requirement.

Added
- **Separate sign-in timeouts** for your home network and the internet, in minutes, 0 meaning never:
  `SESSION_TIMEOUT_LAN` (default 0) and `SESSION_TIMEOUT_REMOTE` (default 30). Both are idle timeouts
  counted from the last time you used the page, and which one applies is judged per request from where
  that request comes from — so a session started at home is not an unlimited session for someone using the
  cookie from the internet.
- Both settings, and the home-network login, can also be changed on the page in Edit mode > Security; what
  is set there wins over the container's variables, and clearing a box goes back to the variable.
- A "sign-in rules are changed" alert event.
- Signing in deliberately now takes priority over any bypass, so you can still change the password or set
  up an authenticator on a network that needs no login.

Compatibility
- `SESSION_HOURS` still works if you have it set, and then decides both timeouts. `MAX_SESSION_DAYS` now
  caps only sessions that have a timeout.

## 1.4.0 — 2026-10-19

Added
- **A Settings page.** Click Settings in the header (home network only) to change every option the
  container has, grouped by what it does, each with a plain-English label and an explanation. Advanced
  options are tucked behind a toggle in each group.
- Settings are kept in `/config/options.json` and win over the container's variables, so the Unraid
  template no longer has to be edited to change something. Reset on any single setting hands it back to
  the variable, or to the built-in default.
- On the first start, every variable the template actually sets is copied into `options.json`, so the page
  opens showing the configuration you already have.
- Most settings now take effect on the next request rather than needing a restart. The ones that are read
  once at start are marked "needs a restart" and listed after you save them.
- Secrets are stored with 0600 permissions and never sent to the browser: the page is only told whether
  one is set. The login password stays out of it and keeps its own Change password flow.
- Adding a future setting means one entry in `options.js`: the page, the settings file and the server all
  read the same schema.

Changed
- The sign-in controls added in 1.3.0 moved from the Security panel to the Settings page, so there is one
  place for settings. Anything 1.3.0 wrote into `settings.json` is moved across automatically on start.
- The optional `/config/server-home.env` file still works and now accepts every option in the schema, but
  the Settings page is the easier route.

## 1.4.1 — 2026-10-19

Fixed
- Alert settings changed on the Settings page took effect only after a container restart: the channels were
  built once at start. They are now read from the current settings each time, so saving an alert setting
  works straight away.

Changed
- Settings > Alerts lists email first, and each channel has its own **Send test** button. The button is only
  enabled once that channel is actually set up and saved, since the server is what sends the message.
- The container icon in both Unraid templates now points at the Unraid-CA-Apps repository.

## 1.4.2 — 2026-10-19

Fixed — this one could lock you out
- Turning on the page lock (`READ_ONLY`) from the Settings page used to block the Settings page as well, and
  because page settings win over the container's variables, changing `READ_ONLY` in the Unraid template
  would not have undone it either. The lock now means "signing in is required before anything can be
  changed": a signed-in visitor can always edit and can always turn it off again. It has no effect when the
  login is off, and the page refuses to set it in that case rather than creating a dead end.
- A locked page now says "Locked — sign in to make changes" with a link, instead of silently hiding Edit.
- The login page bounced you straight back when your home network needed no login, so signing in
  deliberately was impossible. That made the password, the authenticator and the unlock unreachable on a
  default setup. It now shows the form unless you are genuinely signed in.

Changed
- The setting is now called "Require signing in before anything can be changed" rather than "Lock the page".

## 1.5.0 — 2026-10-19

Settings now live on the Settings page. The Unraid template keeps only what the container needs before it can start.

Changed
- The template lists only: the Docker address (`DOCKER_HOST`), `TRUST_PROXY`, the password, and the mapped folders. `STATS_DISKS`, `UPDATE_STATUS_FILE` and `TEMPLATES_DIR` are also template-only, though not listed in the template. These are shown read-only on the Settings page, marked *Unraid template only*.
- Everything else is set on the Settings page. A new install starts with the defaults and is configured there.
- Existing containers are unaffected: they keep their variables, and the page's own values still win over them.

Fixed
- Trying to change a template-only setting on the page is refused, with a message pointing to the template.

Note: Unraid keeps your saved copy of the template, so an existing container keeps its old list of variables. That is harmless.

## 1.6.0 — 2026-10-19

Added
- A small clock in the header, beside the page title. Choose it on the Settings page under *The page*: digital, analog, or both; an analog face with tick marks, numbers or nothing; 12- or 24-hour time; seconds on or off; and a short, long, numeric or no date. It shows the viewer's own time, from their device, written the way their region writes dates. On a phone only the time is shown. Hovering over it shows the full date.
- New settings: `CLOCK` (`off`, `digital` (default), `analog`, `both`), `CLOCK_FACE` (`ticks`, `numbers`, `plain`), `CLOCK_24H`, `CLOCK_SECONDS`, `CLOCK_DATE` (`short`, `long`, `numeric`, `none`).

## 1.6.1 — 2026-10-19

Changed
- Project files are organised into folders: the server in `src/`, the page's scripts in `public/js/` and its stylesheet in `public/css/`. Nothing changes for an installed container: same settings, same `/config`, same port. The image now starts with `node src/server.js`.
- The files the login page may load before anyone signs in moved with them (`/js/login.js`, `/js/theme.js`, `/css/style.css`); everything else still needs a sign-in. A new test checks both, and that every file the two pages refer to exists.

Fixed
- Someone not signed in who asked for a file inside a folder (for example `/js/app.js`) was redirected to `login` relative to that folder, which redirected again in a loop. The redirect now climbs out of the folder first (`../login`) and still works behind a proxy under a sub-path.
- A long value shown on a template-only setting wraps instead of running off the page on a phone.

## 1.6.2 — 2026-10-20

Fixed
- Typing in a box on the Settings page (the main domain, a timeout, a password…) lost focus after every letter, because each keystroke redrew the whole page. Typing now only updates what depends on it — the setting's *unsaved* tag and Reset button, the count on its tab and the Save button — so the box keeps focus and the cursor stays where it was.

## 1.7.0 — 2026-10-20

Full control of Nginx Proxy Manager proxy hosts from the dashboard.

Added
- **Remove** in the Nginx Proxy Manager panel deletes a proxy host from NPM, after a confirmation. It is only offered for a host that forwards to that app, or one under your main domain that no container uses; the server checks this again before deleting. A host that sends traffic somewhere else is still never touched.
- **No proxy** per app: a host is never created for it, automatically or by Create. Removing an app's host sets it, so automatic creation can't put the host back. **Allow proxy** undoes it.
- Hidden apps are now listed in the panel. One that still has a proxy host — and so is still reachable from the internet — is flagged *reachable* at the top, with a warning. Hosts under your main domain that no container uses any more are listed as *no container*, also removable.
- `NPM_AUTO_SCOPE`: automatic creation covers **only containers added from now on** (default) or **every app with a web page**, which creates all the missing ones straight away and fills in any that go missing.
- A *Proxy hosts are removed* alert event.

Changed
- Automatic creation (`NPM_AUTO_SYNC`, still off by default) and its interval now apply as soon as they are saved, without a restart. It skips hidden apps and apps set to no proxy.
- **Preview** is now **Check for missing hosts**; Create only shows when there is something to create.

## 1.7.1 — 2026-10-20

Changed
- Proxy hosts have their own **Proxies** page, opened from a button at the top (home network, once Nginx Proxy Manager is set up), instead of a panel at the bottom of Edit mode. It checks NPM as it opens, and filters the list into *Needs attention* (hosts that keep a hidden or "no proxy" app reachable, or that belong to no container), *Missing*, *In place*, *No proxy* and *Left alone*. It opens on *Needs attention* whenever there is something there.
- Automatic creation can be switched on and off, and its scope and interval changed, right on the Proxies page.
- Proxies, Settings and Visitors can be switched between directly from the header; the open page's button reads *Apps* to go back. Edit mode keeps a short card that opens the Proxies page.

Fixed
- The Proxies page fits a phone screen (the scope menu and the minutes box no longer push it wider).

## 1.7.2 — 2026-10-20

Changed
- A proxy host that answers for one of your apps' addresses but sends the traffic somewhere else can now be removed from the Proxies page too. It is listed under **Points elsewhere** (was *Left alone*), is still never changed automatically, and removing it asks a second time, saying exactly what stops being reachable. The app is set to no proxy afterwards; Allow proxy and then Create gives it its own host.
- A row says when its proxy host also answers for other addresses, since removing the host removes those too.
- Two apps wanting the same address now show under their own *Duplicate address* filter.

## 1.7.3 — 2026-10-20

Fixed
- **Check again** on the Proxies page gave no sign that it had run: when nothing had changed the page looked the same, and the connection line's host count was cached for up to a minute, so it could stay stale even when the list did change. Checking now also refreshes the connection line, shows a *Last checked* time with what it found (missing, in place, pointing elsewhere, needing attention), and pops up the same summary when you press it. It always asked Nginx Proxy Manager directly; it is not tied to the automatic-creation timer, and it never creates anything.

## 1.8.0 — 2026-10-20

Added
- **Add all missing** and **Remove all** on the Proxies page. Both ask first and name every address. Add all creates a host for every app on the homepage that has none (hidden and no-proxy apps are left out). Remove all deletes every host in the list, including ones that point elsewhere (the confirmation says so), and leaves the automatic-creation setting as it is.
- **Auto-create**, per app, on every app row: untick it and automatic creation never makes that app's host, while Create and Add all missing still can. Kept as `"autoProxy": false` for the app in `settings.json`.

Changed
- Removing a host (one at a time or with Remove all) now unticks that app's Auto-create instead of setting it to no proxy, so the timer can't put it back but Add all missing can. **No proxy** stays the stricter choice: nothing creates a host for that app, not even Add all. Apps set to no proxy by earlier versions stay that way.

## 1.9.0 — 2026-10-20

Added
- **The remote view only shows apps that really answer.** With Nginx Proxy Manager set up, an address made up from the main domain only appears to internet visitors when NPM has a proxy host that reaches that app; an address typed in by hand (or set by a label) always appears. NPM's host list is read at most once a minute and straight after any change on the Proxies page, and the last list is kept if NPM can't be reached. `REMOTE_ONLY_PROXIED` (on by default) turns it off.
- **Home-network links on the remote view.** Signed in with the password over the internet, a *Links: Internet / Home network* switch appears at the top; *Home network* lists your apps by their LAN addresses, including ones with no proxy host. It starts there by itself when your public address matches the server's (looked up from Cloudflare every 30 minutes), and remembers your choice per browser. The match is only a hint and grants nothing — no Edit, no Settings, the login is still needed — and nobody who isn't signed in ever receives a LAN address. `REMOTE_LAN_LINKS` (on by default) turns it off.

Fixed
- A test could read `options.json` before the first start had finished writing it.

## 1.9.1 — 2026-10-20

Fixed
- The template's icon, and the Unraid tile's icon, pointed at the `master` branch of Unraid-CA-Apps while the template itself points at `main`. Both now use `main`.

## 1.9.2 — 2026-10-20

Fixed
- The Internet / Home network switch on the remote view seemed to do nothing: when every app has a proxy host, both settings show the same tiles, and only the address each one opens changes. Tiles on the remote view now show the address they open (for example `plex.example.com` or `192.168.5.105:32400`), and switching says which addresses the tiles now use.

## 1.10.0 — 2026-10-22

Added
- **Browser bookmarks** in Edit mode: download every app as a bookmarks file (the standard format Chrome, Edge, Firefox and Safari all import), inside one folder called "Server" unless you rename it. Choose home-network addresses, internet addresses or both (in two sub-folders), a sub-folder per group, and whether apps hidden from the homepage are included. Internet addresses are only included for apps really reachable from the internet. The choices are remembered in your browser.
- The home-network view now says which apps' internet addresses really work (the same check the remote view uses), for the bookmarks file.

## 1.10.1 — 2026-10-22

Changed
- Browser bookmarks moved out of Edit mode: a **Bookmarks** link beside the clock opens the bookmark choices in a small window on the main page (just the bookmark icon on a phone). It works on the internet view too when you are signed in, with that view's home-network and internet addresses.

## 1.10.2 — 2026-10-22

Fixed
- **Internet addresses could be left out even though they worked.** Hosts in Nginx Proxy Manager set up the usual Unraid way — forwarding to the container's name and internal port (`sonarr:8989`) rather than the server's address and published port — were treated as pointing somewhere else. So the bookmarks file had no internet links (its *Internet addresses* and *Both* choices were greyed out), the remote view hid those apps, and the Proxies page listed them under *Points elsewhere*. A host for an app's address now counts as working wherever it forwards, and one that forwards to the app's container name is shown *In place*.
- **The bookmarks window never greys a choice out without saying why.** Each choice shows how many links it gives; when one gives none, the window says why (no main domain set yet, or which apps have no proxy host) and what to do.
- Right after creating or removing a proxy host, the remote view and the bookmarks file could use NPM's old host list for up to a minute. They now wait briefly for the fresh one.

## 1.11.0 — 2026-11-14

Added
- **Rename an app's address** on the Proxies page: `npm.example.com` instead of `nginxproxymanager.example.com`, without renaming the container. If the app already has a proxy host, Nginx Proxy Manager's host is renamed with it (only its address changes; untick that to leave the old host alone, listed as having no container). Names another app or another NPM host already uses are refused, and a blank name goes back to the container's name. Tiles, bookmarks, the internet view and automatic creation follow the new name. This is the one edit the page ever makes to an existing host, and only when you ask for it. Renames can be sent as alerts (*An app gets a new internet address*).

## 1.12.0 — 2026-11-26

Added
- **Browser bookmark sync.** A new browser extension, *Unraid Home Bookmarks* (`extension/` in the repository; Chrome, Edge, Brave), keeps a bookmarks folder in step with the homepage: new apps are added, renamed or re-addressed ones updated, removed ones deleted, on a timer and when the browser starts. Same choices as the bookmarks file (folder name, home/internet/both, group sub-folders, hidden apps) plus where the folder goes. It only works on your home network; away from home, or if the homepage lists nothing, it leaves the folder alone. It only ever touches its own folder, and edits in place so the browser's own sync carries changes to other devices.
- `GET /api/bookmarks`: the read-only list the extension reads (home network only; each app's home-network address with the server's address filled in, and its internet address when it really works).

## 1.13.0 — 2026-11-26

Added
- **Address details.** Click any address on the Visitors panel (recent failed sign-ins and blocked requests, busiest addresses) or in the Activity log for a popup: who it is registered to (network, owner, range, country, registry, dates, abuse contact; RDAP via rdap.org), its reverse DNS, and everything the visitor history recorded from it (first and last seen, countries, kinds of event, scanned paths, latest events). Links open it on whois.com, AbuseIPDB, ipinfo.io, Shodan and bgp.he.net. Home network only; your own network's addresses are never looked up; answers are cached for a day.
- **Version number** at the bottom of the page (home network only), linking to this changelog.
- **Extension download.** The bookmarks extension is now in the image and can be downloaded from the page: *Bookmarks extension* at the bottom, or *Download extension* in the Bookmarks window, which also says how to install it. A GitHub workflow publishes the same zip on the `bookmarks-extension` release, linked from the README.

## 1.14.0 — 2026-11-26

Added
- **Security overview** at the top of the Visitors page: a checklist of how the page is protected (login, authenticator, home-only changes, lockout rules, sign-in timeouts, country filter, Cloudflare Access, Docker access, alerts and more), problems first, each saying where to change it; the addresses locked out right now, with **Unlock**; and for today, 7 or 30 days the wrong passwords, lockouts, blocked requests, scans, attacking addresses and countries, every sign-in from the internet (to check you recognise them) and the most active attackers.
- **Recent activity** now shows allowed access as well as blocked: *Blocked & failed*, *Allowed* (page loads, sign-ins, sign-outs, apps opened) or *Everything*, optionally only from the internet, 50 at a time with **Load more** back through the whole recorded history. Scans are included with the blocked events.

## 1.15.0 — 2026-11-26

Added
- **Bookmarks extension for Firefox.** The same extension as a Firefox add-on (`.xpi`), tested in Firefox 162: syncing, renames, group moves, the folder's place, *both* addresses, leaving the folder alone when the homepage can't be reached, and the warning badge. It is unsigned, so it installs for good in Firefox Developer Edition, Nightly or ESR (and LibreWolf, Waterfox) with `xpinstall.signatures.required` set to false, and temporarily in any Firefox from `about:debugging`. The page's *Bookmarks extension* link gives the right file for your browser, and the Bookmarks window offers both with install steps. The release workflow publishes `unraid-home-bookmarks.xpi` next to the `.zip`.

Changed
- Extension 1.1.0: it asks for permission to read from your server's host name or address on any port, since Firefox can't grant a single port; Save works from a click or Enter, which Firefox requires for the permission question; the place is labelled for Firefox's Bookmarks Toolbar too.

## 1.15.1 — 2026-11-26

Fixed
- **Firefox extension couldn't reach the homepage** ("Couldn't reach your homepage" on every sync). Firefox's Manifest V3 extensions quietly upgrade every `http://` request to `https://`, which a homepage on a plain home-network address doesn't answer. The Firefox manifest now turns that upgrade off (extension 1.1.1). The message also names the address it tried and whether it timed out.
