# Reaching your apps from the internet

The recommended way to reach the page (and your apps) from outside is a **Cloudflare Tunnel**: nothing is opened on your router, Cloudflare terminates https, and you can add Cloudflare Access (a login in front of everything) and country rules.

```
Browser ──https──▶ Cloudflare ──tunnel──▶ cloudflared ──http──▶ Nginx Proxy Manager (port 8080) ──▶ each app
                  (DNS, TLS, Access,                            (one proxy host per app)
                   WAF, country rules)
```

Server Home itself can be one of the apps behind this, and it decides what an internet visitor may see: the **remote view** (only apps with a Remote URL, no editing).

**Nothing here is required.** The homepage works without any of it, and it doesn't need Cloudflare to be set up through this app: it only needs to know your domain.

## Already have a tunnel (or another way in)?

If Cloudflare (or anything else) already gets internet traffic to Nginx Proxy Manager and your apps open from outside, **skip the step-by-step below and the Cloudflare helper**. This is all that matters:

| Setting | Needed? |
|---|---|
| **Main domain** (Settings → Reaching apps from the internet) | **Yes**, if you want internet addresses. Use the domain your NPM hosts are under. Each app gets `https://<container-name>.<domain>`; where your names differ, use **Rename** on the Proxies page or type the address on the tile. |
| **Nginx Proxy Manager** address, user and password (Settings → Nginx Proxy Manager) | Only for the **Proxies page** (seeing, creating, renaming and removing proxy hosts) and for hiding apps without a host from the internet view. See [the Proxies page](#nginx-proxy-manager-the-proxies-page) below. |
| *Forward traffic to* (NPM) | Only if NPM should forward to an address other than the one in NPM's admin address. |
| **Cloudflare** API token, account ID, tunnel ID | **No.** Fill them in only if you want the tunnel's health shown under Connections (a token with just *Account → Cloudflare Tunnel → Read* is enough) or want the helper to add something. |
| *Tunnel sends traffic to*, *Zone ID*, *Access login allows these emails* | **No.** They are only used by the Cloudflare helper. |
| *Believe the address headers from my proxy* (`TRUST_PROXY`) | Leave it **on** (the default): it is how the real visitor address and country get through the tunnel and NPM. |
| Country filter | Optional. It uses the country Cloudflare adds to each request, so it works with any Cloudflare-fronted setup. |

Two things to check once, because the Proxies page creates NPM hosts the same way every time:

1. **New names need a route.** With one wildcard route (`*.example.com` to NPM, plus a wildcard DNS record), every host the Proxies page creates works straight away. If your tunnel has one public hostname per app instead, add a route for each new name in Cloudflare (the app shows the host as *In place*, but the address won't open from outside until then), or add a wildcard route once.
2. **The tunnel should reach NPM's HTTP port.** Hosts the app creates are plain HTTP with no certificate, because Cloudflare already handles HTTPS. If your tunnel sends traffic to NPM's HTTPS port, NPM won't answer for those hosts.

Cloudflare Access in front of your apps is still worth having if you don't use it yet; you can set it up in Cloudflare's dashboard (Zero Trust → Access → Applications) without this app.

## Setting it up from scratch

1. **A tunnel.** In Cloudflare Zero Trust → Networks → Tunnels, create a tunnel and run cloudflared on the server (the Unraid "cloudflared" template works). Note the **tunnel ID** and your **account ID**.
2. **Main domain on this app.** Set `REMOTE_DOMAIN=example.com` (or type it in Edit mode → *Remote domain*). Every container with a web UI now gets `https://<container-name>.example.com` as its Remote URL. Give a tile its own Remote URL, or type `-` to keep it off the internet.
3. **A route for every hostname.** The simplest is one wildcard: a tunnel public hostname `*.example.com` → `http://<server-ip>:8080` (Nginx Proxy Manager's HTTP port, with no TLS and no forced https in NPM, because Cloudflare already ends TLS), plus a wildcard DNS record `*.example.com` CNAME to `<tunnel-id>.cfargotunnel.com` (proxied). The **Cloudflare helper** below can create both.
4. **A proxy host per app in NPM**, forwarding `sonarr.example.com` → `http://<server-ip>:8989` and so on. The **Proxies page** (below) creates them all.
5. **Cloudflare Access (strongly recommended).** Put a login in front of `*.example.com` (Zero Trust → Access → Applications → self-hosted, policy "allow" for your email/SSO). The helper can create this too. Note that it also gates apps with their own mobile clients (Plex, Home Assistant app, etc.); give those a bypass policy or leave them off the wildcard.
6. **Tell the app it's behind Cloudflare.** Defaults already do: `TRUST_PROXY=true` reads the real visitor address and country from Cloudflare's headers, and `REMOTE_READ_ONLY=true` means editing only works from your LAN.

## Cloudflare helper (optional, for new setups)

**You don't need this if your tunnel already works.** It is a shortcut for the Cloudflare side of a new setup, in Edit mode → Cloudflare. Set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TUNNEL_ID` and the Remote domain. **Preview** shows what is missing; **Add** creates it:

| Step | What is added |
|---|---|
| Access (only if `CLOUDFLARE_ACCESS_EMAILS` is set) | A self-hosted Access app for `*.example.com` with an allow policy for those emails |
| Tunnel rule | Ingress rule `*.example.com` → `CLOUDFLARE_SERVICE` (default `http://<server>:8080`), inserted before your catch-all; all other rules untouched |
| DNS | Proxied CNAME `*.example.com` → `<tunnel-id>.cfargotunnel.com` |

It applies Access first, then the tunnel rule, then DNS, so nothing is exposed before it is protected. It **only adds**: an existing record, rule or Access app is never edited or deleted, and a conflicting one is reported as "differs" and left alone.

**API token** (Cloudflare → My Profile → API Tokens → Create Custom Token): *Zone → DNS → Edit*, *Zone → Zone → Read* (for your zone), *Account → Cloudflare Tunnel → Edit*, and *Account → Access: Apps and Policies → Edit* only if you use the Access step. Limit it to your account and zone. **Only want the tunnel's health under Connections?** *Account → Cloudflare Tunnel → Read* is all that needs. The token is kept only in `/config/options.json`, never in `settings.json`, and never sent to the browser.

Limits and honesty notes:
- Tunnel rules can only be changed through the API for tunnels **managed from the Cloudflare dashboard**, not tunnels driven by a local config file.
- It was written against Cloudflare's documented v4 API and tested against a mock of it, **not a live account**. Use Preview first and check the result in the Cloudflare dashboard.
- Every change is logged in the activity log (and can alert you).

## Nginx Proxy Manager (the Proxies page)

If you use [Nginx Proxy Manager](https://nginxproxymanager.com/) behind the tunnel, the app can create the proxy hosts for you instead of you adding each one by hand.

1. In NPM, create a separate user (Users → Add User) with **Proxy Hosts: Manage** and everything else hidden, and **no two-factor login**. Don't reuse your admin account.
2. On this container set `NPM_URL`, `NPM_USER` and `NPM_PASSWORD`. **`NPM_URL` is the NPM *admin* address** — the address you open NPM's own admin page on (its port 81 in the container, usually :7818 on Unraid) — not the 80/443 port it serves your proxied sites on — for example `http://192.168.5.105:7818`. Pointing it at the proxy port is the usual mistake; the connection check then reports HTTP 405. `NPM_FORWARD_HOST` is the address NPM should forward to (your Unraid IP); if blank it uses the host in `NPM_URL`.
3. Open the page from your home network and click **Proxies** at the top (it appears once NPM is set up; Edit mode has a shortcut to it too). The page checks NPM as it opens and lists, for every app with a web UI and a Remote URL, the host name (e.g. `sonarr.example.com`), where it forwards (`http://192.168.5.105:8989`, the app's published port) and what NPM has for it. Missing ones for apps on your homepage are ticked; untick any you don't want, or press **Select none** and tick just the ones you do, then **Create**. Your ticks stay as they are while you work on the page.
4. Each host is created like one you'd add by hand: Websockets on, Block Common Exploits on, and **no certificate and no forced HTTPS** (Cloudflare ends TLS; the tunnel reaches NPM over plain HTTP, so forcing HTTPS here would loop). Set `NPM_ACCESS_LIST_ID` to put an NPM access list on every new host.

**Anything with a proxy host can be reached by anyone who guesses its address**, whether or not it's on your homepage. Hiding a tile doesn't remove its host, so the panel keeps listing hidden apps and flags any that still have one as **reachable**, at the top of the list. It also lists the other hosts under your main domain, whoever made them, and works out which container each one forwards to from where it sends the traffic: the container's name (`plex:32400` on a shared Docker network), one of the container's own addresses (a br0 address, or its bridge address and port), the server's address and a port the container publishes (`192.168.5.105:18989`), or exactly where the app's tile points. A host that matches nothing (for example one left behind by a container you deleted) is listed as **no container**.
- **Hosts you made yourself in NPM, under your own name**, are picked up. If an app's own address (`plex.example.com`) has no host but one of yours forwards to it (`movies.example.com`), that host is the app's address: the row shows it **in place (own name)**, and tiles, bookmarks, the internet view and the uptime checks use `movies.example.com`. Automatic creation and Add all missing don't make a second one. This only applies to addresses made from the container's name; a name you gave it with **Rename**, or a Remote URL you typed, is kept as it is. If several of your hosts forward to one app, the oldest is its address, and the rest are listed as **other address** for that app (shown under *In place*, or *Needs attention* if the app is hidden or set to no proxy). So is a host for a container with no web address on the homepage. They can be removed like any other.

- **Remove** deletes that proxy host from NPM, after you confirm. It's offered for the host that answers for an app's address, and for one under your main domain that no container uses. A host that answers for an app's address but sends the traffic somewhere else is listed under **Points elsewhere**: it's never changed automatically, and removing it asks a second time, saying what stops being reachable. Deleting a host removes every address it answers for, so the row says when it serves other names too. Removing an app's host also unticks its **Auto-create**, so the automatic-creation timer doesn't quietly put it back; **Create** or **Add all missing** still can.
- **This homepage** has a row of its own, marked *this homepage*, even though it has no tile. If a proxy host already forwards to it (to `unraid-home:8080`, or the server's address and port), that host is its host whatever it's called, such as `home.example.com`, so it isn't listed as having no container, and its address is the homepage's internet bookmark. With no host it shows as missing, and only its own **Create** makes one: automatic creation and **Add all missing** never put the homepage on the internet, and **Remove all** never takes its host away. Its own **Remove** still can, and warns what stops working.
- **Add all missing** creates every missing host for apps on your homepage, and **Remove all** deletes every host in the list (including ones that point elsewhere), except the homepage's own. Both ask first and name the addresses. Remove all leaves your automatic-creation setting as it is and unticks Auto-create for each app whose host it removed.
- **Auto-create**, on each app's row, decides whether automatic creation may make that app's host. Unticked, the timer skips it, but **Create** and **Add all missing** still can.
- **Rename** gives an app another name in its address: `npm.example.com` instead of `nginxproxymanager.example.com`. Type the new name (letters, numbers and dashes) and Save; a blank name, or **Use <container name>**, goes back to the container's own name. If the app already has a proxy host, ticking *Rename its proxy host in Nginx Proxy Manager too* (on by default) changes that host's address in NPM straight away — only the address, nothing else about the host. Unticked, the old host is left as it is and listed as another address for that app, ready to remove, and the new address shows as missing until you create it. A name another app or another NPM host already uses is refused. Tiles, bookmarks, the internet view and automatic creation all use the new address. Rename only covers addresses made from the main domain; one you typed into a tile's Remote URL, or set with a label, is changed there. If the host has an SSL certificate, it was issued for the old name, so request a new one in NPM afterwards; and if Cloudflare has a route per name rather than one wildcard, add one for the new name.
- **No proxy** is stricter: a host is never created for that app, automatically, by **Create** or by **Add all missing**. **Allow proxy** undoes it, and so does creating one for it by hand.
- **Automatic creation** (off by default; switch it on, pick its scope and interval right on the Proxies page, or in Settings → Nginx Proxy Manager) creates hosts on a timer, every `NPM_SYNC_MINUTES` (default 10). Choose whether it covers **only containers added from now on** (the default: anything already on the server is left for you to decide) or **every app with a web page**, which creates all the missing ones straight away and fills in any that go missing later. Either way it skips hidden apps, apps set to no proxy and apps with Auto-create unticked, and it never removes anything. Changes apply without a restart.

Only containers are synced; custom links aren't. The NPM password is stored in `/config/options.json` (0600) and never sent to the browser, and the panel only works from your LAN (not through the tunnel). The NPM user needs **Proxy Hosts: Manage**, which includes deleting.

Remember each hostname still needs the tunnel route (a wildcard `*.example.com` route to NPM's HTTP port covers them all) and, ideally, a Cloudflare Access policy. `dev/mock-npm.js` is a fake NPM for trying this out without touching the real one.

## The internet view

1. Point the tunnel at `http://unraid-home:8080` (or the server IP and your port). Leave `TRUST_PROXY` at its default so the real visitor address and country are read from Cloudflare's headers.
2. **Put Cloudflare Access in front too** (Zero Trust → Access → Applications, allow only your email/SSO). The built-in login is a second layer, not a replacement.
3. **Remote URLs** — Edit a tile and fill in **Remote URL** (e.g. `https://sonarr.example.com`). Over the internet the page shows **only tiles that have a Remote URL**, linking to that address; on your LAN everything works as before and uses the normal link. The remote view never receives container images, hidden tiles or settings, and only someone signed in with the password ever gets LAN addresses (see *Home-network links* below). Containers can also set it with the label `homepage.remote-url`. Each remote hostname needs its own tunnel route, and should have its own Access policy.
   **Automatic Remote URLs** — instead of filling each one in, set your main domain: the `REMOTE_DOMAIN` variable, or the **Remote domain** box at the bottom of Edit mode (the page's setting wins over the variable). Every container with a web UI then gets `https://<container-name>.<domain>` (e.g. `https://sonarr.example.com`) unless you give it its own Remote URL or a `homepage.remote-url` label. Type `-` in a tile's Remote URL box to keep that tile off the remote view. Containers with no web UI (databases and the like) and custom links are never auto-exposed. `REMOTE_URL_TEMPLATE` changes the pattern (default `https://{name}.{domain}`). You still need a tunnel route (and ideally an Access policy) for each hostname; a wildcard route such as `*.example.com` covers them all.

   **Only apps that really answer** — with Nginx Proxy Manager set up, an automatic address only appears on the remote view when NPM has a proxy host for it (forwarding to the app's address and port, or to its container name the usual Unraid way), so internet visitors don't get tiles that lead nowhere (or a list of everything you run). An address you typed into a tile yourself, or set with a label, always shows, since it may be served by something other than NPM. The page reads NPM's host list at most once a minute, and again straight after any change on the Proxies page; if NPM can't be reached it keeps using the last list it saw. `REMOTE_ONLY_PROXIED=false` turns this off.

   **Home-network links** — signed in with the password over the internet, **Open apps by** at the top offers *Home network* as well as *Internet*. *Home network* lists your apps by their LAN addresses, including ones that aren't shared to the internet, for when you opened the internet address but are actually at home. The server can't see your LAN address through the tunnel, so it compares your public address with its own (looked up from Cloudflare every 30 minutes) and starts on *Home network* when they match; your own choice is remembered per browser. A match is only a hint — providers that share one address between many customers would match too — so it never counts as being on your home network: no Edit, no Settings, and the login is still required. LAN addresses come from `HOST_IP`, or the address you last opened the homepage by at home. Nobody who isn't signed in ever gets them, and `REMOTE_LAN_LINKS=false` turns the switch off.
4. **Remote edits are off** (`REMOTE_READ_ONLY=true`, the default): editing, theme changes and password changes only work from your home network. The dark-mode button still works everywhere.
5. **Geo filtering** — `GEO_ALLOW=US,CA` lets only those countries in; or `GEO_BLOCK=CN,RU` refuses those. Country comes from Cloudflare's `CF-IPCountry` header (the app has no IP database of its own), which is only trusted when it arrives from a private address, so it can't be forged from the internet. Traffic from your LAN is never geo-filtered. Unknown country is `XX`, Tor is `T1`; with an allow-list, unknown is refused. Cloudflare's own WAF country rules do the same job before traffic reaches your server, so use whichever you prefer (or both).

## Country and host filtering

`GEO_ALLOW=US,CA` (or `GEO_BLOCK=CN,RU`) filters internet visitors using Cloudflare's `CF-IPCountry` header; LAN traffic and your own devices on Tailscale are never filtered. `ALLOWED_HOSTS` restricts which host names may reach the app. Cloudflare's own WAF rules do the same job earlier, so use either or both.

## Tailscale: tailnet links

If your apps are on your tailnet, the page can open them by their tailnet addresses. Choosing **Tailnet** under **Open apps by** at the top switches every tile, and lists only the apps that have such an address. Groups, pages and the look stay the same. Opened over your tailnet, the page starts on Tailnet.

1. Go to **Settings → Reaching apps from the internet** and enter your **Tailnet name**, like `tail1234.ts.net`. It is on the **DNS** page of the Tailscale admin console. (Opened by its own `.ts.net` address, the page offers to fill it in.)
2. That's all for apps found by themselves:
   - **Unraid's Use Tailscale option**: the host name, path and port from the container's template.
   - **TSDProxy**: containers with `tsdproxy.enable=true`, under `tsdproxy.name` or else the container's name, and the web port from `tsdproxy.port.*`.
3. For anything else, or when the name is different, open the tile in Edit mode and fill in **Tailnet URL**. A `100.x` address works too. Enter `-` to leave the app out. The label `homepage.tailnet-url` does the same from a template.

Good to know:

- The page only reads container labels; it doesn't talk to Tailscale. If Tailscale renamed a machine because the name was taken (`plex-1`), or TSDProxy gets its names from its own list file instead of labels, enter the address on the tile.
- `https://` addresses need **MagicDNS** and **HTTPS Certificates** turned on in the Tailscale admin console.
- **Opening this page over Tailscale:** with Tailscale on the server itself, `http://<server's 100.x address or name>:8484` counts as your home network: no login by default, and Edit works.
- Through **Tailscale Serve** or **TSDProxy** it counts as coming from the internet: sign in first, and Edit is only available on your home network. The country filter doesn't apply. Tailnet addresses are never shown to anyone who isn't signed in with the password.
- If you filled in **Only answer to these host names** (`ALLOWED_HOSTS`), add the Tailscale name and `100.x` address you use, or they are refused.
