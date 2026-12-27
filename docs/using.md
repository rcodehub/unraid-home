# Using the homepage

## How discovery works

For each container it picks, in order:

| | Where it comes from |
|---|---|
| **Link** | `homepage.url` label → the **WebUI** field from the container's Unraid template (`net.unraid.docker.webui`) → a guess from the first published web-looking port |
| **Icon** | `homepage.icon` label → the **Icon URL** from the Unraid template → [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) matched by image name → a coloured letter |
| **Name / group** | `homepage.name` / `homepage.group` labels, else container name / "Apps" |

Unraid's `[IP]` and `[PORT:xxxx]` placeholders are resolved the same way the Docker tab does it: published ports are mapped to the host port, and containers on `br0` (their own LAN IP) link to that IP directly.

The page re-scans every 15 seconds, so new containers appear on their own (automatic refreshing pauses while you're in Edit mode, so the page never moves under you). Stopped containers are shown dimmed.

## Copying links

Each tile with a link has a small copy button that copies the app's root address — any path in the link (like `/web/index.html` or `/system/status`) is left off. It offers **Copy with port** (`http://192.168.1.10:8989`), **Copy without port** (`http://192.168.1.10`) and **Copy without http://** (`192.168.1.10:8989`); links with no port get just the URL and the no-`http://` version. It works on plain `http://` LAN addresses too.

## Hover summaries

Hover over a tile (or tab to it) for a small popup with a short description of what the app is, plus its image, how long it has been up, and its category. The summary comes from, in order:

1. the container label `homepage.summary`,
2. the **Overview** text from the app's Unraid template, if you map the templates folder (the template adds a read-only path `/boot/config/plugins/dockerMan/templates-user` → `/templates`; only the name, repository, overview and category are read, never ports, paths or variables),
3. the image's own description label (`org.opencontainers.image.description`, which many images set),
4. a built-in list of about 90 popular apps (Plex, Sonarr, Pi-hole, Home Assistant, Grafana...).

Overrides: in Edit mode a tile has a **Summary** box (the auto-detected text shows as its placeholder). Custom links use the same box, and the popup also appears for them. Over the internet the popup shows the summary only. It isn't shown in Edit mode, and on touch screens it appears when a tile gets keyboard focus rather than on hover.

## Customising tiles

Click **Edit** on the page. Each container tile gets a **Remove** button (or **Show** to bring a removed one back), and clicking a tile lets you rename it, change its link or icon, or move it to another group. Blank fields fall back to the detected value, so a container whose template changes later still updates. **+ Add link** adds tiles for things that aren't containers (router, VMs, other servers).

Also in Edit mode:

- **Title** — the page title becomes a text box. Clearing it falls back to the `TITLE` variable.
- **Groups** — add a group with the box at the bottom, rename one by clicking its name, reorder with ↑ / ↓, and delete with ✕ (anything in it moves to "Apps"). Renaming a group onto an existing name merges the two.
- **Group layouts** — each group has a layout menu: **Grid** (tiles wrap across the width, the default), **List ↕** (one per line, vertical), **Row ↔** (a single horizontal line that scrolls sideways) and **Compact** (less space in and around each tile, so more fit). Mix them however you like.
- **Page layout** — the **Groups** menu in the top bar switches between **stacked** (groups one under another), **side by side** (groups flow into columns, as many as fit your screen) and **free-form**. In free-form, drag a group by its ⠿ handle to put it anywhere on the page (it snaps to a small grid) and drag the corner to change its width; groups can overlap if you want them to. Switching to free-form starts from where the groups are now, and new groups appear in a row at the bottom. Positions are saved as percentages of the page width, so they scale with the window; on a phone, free-form falls back to one column in your group order.
- **Group order** — in stacked and side-by-side, drag a group's ⠿ handle onto another group to reorder (or use ↑ / ↓, which also work on a phone).
- **Moving tiles** — **+ Add apps** on a group lists every app from all groups and pages; tick the ones you want and they move there together. Or drag a tile onto another group, or onto another page's **tab** to choose a group on that page. You can also open a tile and pick or type a group in its Group field. Tiles within a group are sorted A–Z.

## Which addresses the tiles open

When your apps have more than one kind of address, **Open apps by** appears at the top. It shows how many apps each choice has, and a line below says where those links work:

- **Home network** — the server's own addresses. Works at home.
- **Tailnet** — Tailscale addresses. Works on any device on your tailnet ([setup](internet-access.md#tailscale-tailnet-links)).
- **Internet** — your public addresses. Works anywhere.

Only choices that have apps are listed; with one kind of address the row isn't there. The page starts on the kind that suits where you are, and remembers what you pick for each place. In Edit mode all tiles show.

## How tiles look

**Theme → Tiles** changes the tiles themselves. It works with every colour theme, applies to everyone who opens the page, and previews as you go; **Save** keeps it, **Discard** puts it back. Start from a ready-made look, then adjust:

- **Arrangement** — the icon **beside** or **above** the text (above: lined up left or centred), the smallest **tile width**, and whether a tile is a **card**, an **outline** or has **no box** until you point at it.
- **Border** — thickness, line (solid, dashed, dotted, double) and colour: the theme's, the accent, high contrast, one you pick, or **by status** (green running, amber paused or starting, red unhealthy, grey stopped).
- **Shading and shadow** — tint the tile evenly or fading out from a corner, in the accent, grey, your own colour or by status, with a strength slider; and a soft, strong, raised or glowing shadow. Anything on *Same as theme* follows the colour theme. Shading and shadow need a tile that is a card; a tile with no box has no border either.
- **Icon** — 24 to 128 px, on a rounded square, circle, square or nothing. Small icon files look soft when enlarged; give the tile a bigger one in Edit mode.
- **Text** — show or hide the title and the description line, the title size, and whether long titles are cut off or wrap over 2 or 3 lines. A hidden title still shows when you point at the tile.
- **Status** — where it goes: on the right, in the top corner, on the icon, before the title, on a **new line** above the title or at the bottom, as a coloured edge, or not at all. On the right or on its own line it can also say the state (*Running*, *Stopped*, *Unhealthy*) or how long it has been running. Over the internet it only ever says the state.

Every group follows these options, whatever its layout. **Compact** groups show small tiles with only the name while the look is **Classic**, and follow your choices as soon as you change it. With the description line off, an app whose internet address isn't answering gets a coloured dot in front of its title instead.

To go back to the original look, pick **Classic**.

**Also show** adds small print under the title, each with its own tick: **CPU and memory**, **network speed**, **ports**, and **version** (or the image's age when it doesn't say). On your home network only. Apps that use the server's own network (host) have no network figures of their own.

## What Docker is doing

Click **Containers** at the top for a window with:

- **Needs attention** — apps that are unhealthy, stopped with an error, ran out of memory, or restarted three or more times by themselves and last started within a day. The same shows as one line at the top of the page. An app you stopped yourself isn't a problem. **Ignore** hides one in this browser until it happens again.
- **Using the most** — CPU (as a share of the whole server), memory and network for each app, refreshed while the window is open.
- **Recent activity** — what started, stopped, crashed or was updated. Kept in `/config/docker-activity.json`.
- **Disk space** — press **Work it out**; it can take a minute.

Click an app's name for its image, version, ports, folders and restarts. Each part can be turned off under **Settings → Docker details**, where you can also turn on **logs**. Nothing here can change a container, and none of it is available over the internet.

## Themes and dark mode

- **☀ / ☾ button** (top bar) flips between light and dark instantly. The choice is remembered per browser, so your phone and your desktop can differ. In the **Theme** panel, **Auto** follows the device setting, and *Use this as the default for new visitors* sets what browsers you haven't chosen for yet will see.
- **Theme** button opens the panel. Pick one of the ten built-in themes (Default, Midnight, Nord, Dracula, Solarized, Forest, Rosé, Glass, High contrast, Terminal) — each has both a light and a dark version — or click **Customize…** to make your own. Changes preview live; **Save** keeps them, **Discard** puts things back.
- A custom theme controls: page, tile, text, muted, border and accent colours (separately for light and dark — flip the ☀/☾ button to edit the other one), an optional page gradient, title and group-heading colours, corner radius, border width, shadow, spacing, font, title size, tile transparency + blur ("glass"), a **background image** (upload one, or paste an address) with fit, fade and blur, and a free-form **Custom CSS** box.
- **Export** downloads the current theme as a `.theme.json` file; **Import** loads one into the editor.
- Uploaded backgrounds are stored in `/config/backgrounds/` (PNG, JPEG, WebP or GIF up to 8 MB). Deleting a theme doesn't delete its image file.
- Themes live in `settings.json` (`"themes"`, `"theme"`, `"mode"`), so they survive updates like everything else. Custom CSS can load images from other sites, so only paste CSS you trust; with `READ_ONLY=true` the Theme panel is hidden (the dark-mode button still works).

## The settings file (optional)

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

Theme settings are stored too (see above). How tiles look is stored as `"tiles"`, e.g. `"tiles": { "arrange": "above", "iconSize": 72 }`, with only what differs from Classic. Layout choices are stored alongside, e.g. `"layouts": { "Media": "list", "Bookmarks": "row" }` and `"pageLayout": "columns"` (or `"free"` with `"positions": { "Media": { "x": 5, "y": 40, "w": 30 } }` — left edge and width in % of the page, top in px); groups not listed use the grid.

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

## Container controls (start, stop, restart)

Optional and **off by default**. Set `DOCKER_CONTROLS=true` and every app tile gets a small power button (visible on hover, always on touch screens) when you're on your home network. It offers **Restart** and **Stop** for a running container, or **Start** for a stopped one; Stop and Restart ask for confirmation. It never appears over the internet or in the remote view, requires being signed in, and the server also refuses the request itself if it didn't come from your LAN or if `READ_ONLY=true`. The homepage can't stop itself (use the Unraid Docker tab for that), and only containers it can currently see are accepted. Each action is logged in the activity log and, if you tick it in the Security panel, can alert you.

This needs more access than the rest of the app: starting and stopping containers is a *write* call to the Docker API, so the app can now change your containers, not only read them. The `:ro` flag on the socket mount does **not** limit this (Docker ignores it for API calls); that is true of the socket mount in general. If you point `DOCKER_HOST` at a socket proxy, it must allow it: for [tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy) set `CONTAINERS=1`, `POST=1` and `ALLOW_START=1`, `ALLOW_STOP=1`, `ALLOW_RESTARTS=1` (and keep everything else off). Leave `DOCKER_CONTROLS` off if you don't want the page to have this power.

## Pages, pins, icons, backup, app install
- **Pages**: Edit mode > Pages. Add a second page and tabs appear; a new group goes on the page you're looking at, and each group has a page menu in its header to move it. A page with nothing on it still has its tab at home, but not over the internet. Search looks across every page.
- **Pin** (the star in Edit mode) puts a tile in a Pinned row on every page.
- **Upload an icon** in the tile editor (PNG, JPEG, WebP, GIF up to 512 KB; stored in `/config/icons`).
- **Backup**: Export / Import settings in Edit mode (a `settings.json.bak` is made before an import). Passwords, 2FA and uploaded images live in `/config`; back that folder up (Unraid's appdata backup does).
- **Browser bookmarks**: the **Bookmarks** link beside the clock opens a small window that downloads every app as a bookmarks file that Chrome, Edge, Firefox and Safari can import, all inside one folder ("Server" unless you rename it). The first bookmark in the folder is **the homepage itself** (named after the page title), even though it has no tile of its own; with both kinds of address it heads each sub-folder, and the Internet one only has it when the homepage has a working internet address. Choose home-network addresses, internet addresses (only apps really reachable from the internet), or both in two sub-folders; a sub-folder per group; and whether hidden apps are included. It works on the internet view too when you are signed in. Importing again adds a second copy, so delete the old folder first. To keep the folder up to date by itself instead, use the browser extension ([Browser bookmark sync](#browser-bookmark-sync-extension)).
  - **Your own folders:** in **Folders and order**, press **+ New folder**, name it (Media, say) and tick what goes in it. To change it later, drag a bookmark onto the folder or out of it, pick a folder from the menu beside a bookmark, or press **Edit** on the folder to rename it, change what's in it or delete it (its bookmarks stay). An app is in one folder at most, and an empty folder isn't put in your browser. With a sub-folder for each group, an app in one of your folders goes there instead of in its group's, your folders come before the groups', and a folder with the same name as a group holds both. With both kinds of address, your folders are in each of the two. This is only about bookmarks: the tiles on the page stay in their groups.
  - **Your own order:** bookmarks are A to Z (the homepage first) until you arrange them. Open **Folders and order** in the same window and drag a bookmark by its handle, or use ↑ and ↓; it's saved on the server straight away and used by the download and by every browser with the extension. With a sub-folder for each group, bookmarks move within their folder and the homepage stays above the folders; without, the homepage can go anywhere. Apps added later go after the ones you've placed, A to Z. **Back to A to Z** clears the order and keeps your folders. Changing it needs the home network (the internet view shows the order but can't change it).
- **Install as an app**: over https (your tunnel domain) your browser offers "Install" / "Add to Home screen". Nothing is cached offline.

## Browser bookmark sync (extension)

The bookmarks file is a one-off copy. To have a bookmarks folder that **keeps itself up to date** — new containers added, renamed ones updated, removed ones deleted — install the small **Unraid Home Bookmarks** extension. It works in Chrome, Edge, Brave and other Chromium browsers, and in Firefox.

**⬇ Download: [Chrome / Edge / Brave (.zip)](https://github.com/rcodehub/unraid-home/releases/download/bookmarks-extension/unraid-home-bookmarks.zip) · [Firefox (.xpi)](https://github.com/rcodehub/unraid-home/releases/download/bookmarks-extension/unraid-home-bookmarks.xpi)** — always the newest version. Your homepage offers the same files: the **Bookmarks extension** link at the bottom of the page gives the one for the browser you're using, and the Bookmarks window has both (home network only). The source is the [`extension`](../extension) folder of this repository; `manifest.json` is Chrome's and `manifest.firefox.json` Firefox's, and everything else is shared.

**Chrome, Edge, Brave**

1. Unzip it somewhere it can stay (for example Documents). It makes a folder called `unraid-home-bookmarks`.
2. Open `chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode**, click **Load unpacked**, and pick that folder. Leave the folder where it is: the browser runs the extension from it. To update, unzip a newer download over it and press the reload button on the extension's card. Chrome may occasionally remind you that a developer-mode extension is installed; that's expected for one that isn't from the Chrome Web Store.

**Firefox**

The Firefox version isn't signed by Mozilla. Regular Firefox only installs signed add-ons for good, so:

1. Use **Firefox Developer Edition, Nightly or ESR**, or a Firefox-based browser that allows unsigned add-ons (LibreWolf, Waterfox). Open `about:config` and set `xpinstall.signatures.required` to `false`.
2. On your homepage, click **Bookmarks extension** at the bottom (or **Firefox** in the Bookmarks window), let the site ask to install, then click **Add**. Or save the `.xpi` and use `about:addons` → ⚙ → **Install Add-on From File**. From then on **Firefox updates it by itself**: about once a day it checks the `updates.json` file on this repository's `bookmarks-extension` release and installs a newer version (unsigned is fine with the setting above). To update straight away, install the newer file over it, or use `about:addons` → ⚙ → **Check for Updates**.
3. **Regular Firefox** can still use it until it closes: `about:debugging` → **This Firefox** → **Load Temporary Add-on**, and pick the `.xpi`.

Firefox may tuck the toolbar button into the puzzle-piece (Extensions) menu; pin it to keep it in view. It needs Firefox 140 or later.

**Then, in either browser**

1. The extension's settings page opens from its toolbar button (**Settings**). Enter your homepage's address as you open it at home (for example `http://192.168.5.105:8484`), choose the folder name, where it goes (bookmarks bar or Other bookmarks), which addresses (home network, internet or both), group sub-folders and hidden apps, and how often to sync (every 15 minutes by default). **Save and sync** asks the browser to let the extension read from your server (that host name or address, any port), then syncs. If Firefox doesn't show the question, allow it under `about:addons` → Unraid Home Bookmarks → **Permissions**.

How it behaves:

- Like the bookmarks file, the folder starts with a bookmark to **the homepage itself**, above the apps and group folders.
- **Order and folders:** the folder follows the order and folders arranged in the homepage's Bookmarks window (A to Z until you arrange it), so every browser matches. Or tick **Keep the order and folders I arrange in this browser** in the extension's settings and arrange it right there:
  - Drag bookmarks anywhere within the folder, or make folders inside it and drag bookmarks into those. They stay where you put them.
  - Folders and bookmarks you add yourself are left alone, so your Media folder can hold bookmarks that aren't on your homepage too.
  - The sync still adds new apps (at the end, or in their group's folder), updates names and addresses, and removes apps that are gone. If one comes back, it goes back to the folder you had it in. A bookmark you delete, or move out of the synced folder, is added again.
  - It's per browser, so one can keep its own arrangement while the others follow the homepage. Turning it off again goes back to the homepage's arrangement and removes what you added inside the folder.
- It reads `GET /api/bookmarks` from your homepage, which only answers on your home network (and is read-only). **Away from home it simply can't reach it, and nothing changes.** It also leaves the folder alone if the homepage lists nothing at all, so a hiccup never empties it.
- **It owns that one folder**: anything you add inside it is removed at the next sync, unless you keep your own arrangement (above). It never touches any other bookmark. If a folder with that name already exists there (say you imported the bookmarks file earlier), it takes it over.
- Changes are made in place (renamed, moved, re-pointed) rather than deleting and re-adding, so the browser's own sync carries them to your other devices — including phones, which can't run extensions. If two computers run the extension, they both look after the same synced folder instead of making a second one.
- If you turned on the home-network login (`REQUIRE_LOGIN_LAN`), sign in to the homepage once in that browser; the extension uses that sign-in.
- The toolbar button shows the last result, **Sync now**, **Settings** and **Open homepage**; a red **!** means it needs attention (address not set, permission not given, or the homepage asked for a login).
- **Updates:** each sync tells the extension which version your homepage carries (the one in its image). When that's newer, the toolbar button shows a blue **↑** and its window says what's new and how to update, with a **Download it** button for your browser's file. The homepage notices too: each sync reports the installed version, so when a browser on your network has an older one, the link at the bottom of the page reads **Bookmarks extension 1.x: update available** (hover it to see which browser and address), and the Bookmarks window says how to update each. In Chrome or Edge that means unzipping the new download over the old folder and pressing the extension's reload button; settings are kept. Firefox does it by itself. Notices start with extension 1.2.0; an older one won't show them, so update it once by hand.

