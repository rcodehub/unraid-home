# Security

*This project was written entirely by AI and has not been tested in every situation. Treat the points below as a starting point and do your own due diligence before exposing it to the internet.*

The page has a login and a set of hardening measures that apply whether or not you expose it to the internet. The step-by-step internet setup is in [Reaching your apps from the internet](internet-access.md).

## Login

- **Password** — set the `PASSWORD` variable (12+ characters), or leave it blank: on first start a random password is generated and printed **once** in the container log (Unraid: Docker tab → unraid-home → Logs). It is stored in `/config/auth.json` as a salted **scrypt hash**, never as readable text or a reversible encryption (there's nothing to decrypt, so there's no key to steal). The file is mode 600. Lost it? Delete `auth.json`, restart, and a new one is generated. Set `PASSWORD` and it takes over (and can't be changed from the page).
- **Change password** — **Settings → Signing in and access → Change password**, from your home network (or the **Password** button in Edit mode). You need to be signed in: if you aren't, the button sends you to sign in first and then opens the form. A password set with `PASSWORD` in the template can only be changed there. Changing it signs every other device out.
- **Who has to sign in** — by default **your home network does not**: anyone who can reach the page on your LAN sees it and can change it without a login, which is how most homepages work. Traffic from the internet always needs the login, whatever you set. Turn `REQUIRE_LOGIN_LAN=true` (or tick *Ask for the login on my home network too* in Edit mode → Security) to require it at home as well. You can always sign in deliberately even when it isn't required — that is how you change the password or set up an authenticator.
- **How long a sign-in lasts** — two idle timeouts, in minutes, with **0 meaning never**: `SESSION_TIMEOUT_LAN` (default **0**, never) and `SESSION_TIMEOUT_REMOTE` (default **30**). Both are also editable in Edit mode → Security, and the page's setting wins over the variable. They are *idle* timeouts counted from the last time you used the page, so a tab you keep using never signs you out. Which one applies is decided per request from where that request comes from, so a session started at home does not become an unlimited session for someone using the cookie from the internet. `MAX_SESSION_DAYS` (7) caps the total life of a session that has a timeout; it does not apply when the timeout is 0. The old single `SESSION_HOURS` still works if you have it set, and then decides both.
- **Sessions** — signed, HttpOnly, SameSite=Lax cookies (Secure when you're on https). The signing key is generated into `/config/session.key`. Changing the password signs every device out.
- **Brute-force protection** — `LOGIN_MAX_ATTEMPTS` (5) wrong passwords within `LOGIN_WINDOW_MINUTES` (15) lock that address out for `LOGIN_LOCKOUT_MINUTES` (15); each repeat doubles the lockout, up to a day. The correct password still works while an address is locked out (and clears the lockout), but a locked-out address may only try once every 10 seconds, so guessing isn't any faster. Set `LOCKOUT_ALLOWS_PASSWORD=false` for a hard lockout that refuses even the right password until it ends. If many different addresses are guessing at once, logins are throttled for everyone to one attempt every couple of seconds. All requests are also rate limited per address (`RATE_LIMIT_PER_MIN`, 600), `/api/health` included. Lockouts count per IPv4 address and per IPv6 **/64**, so an attacker who has a whole IPv6 block can't use a fresh address for each guess. Failures and lockouts appear in the container log.
- **`TRUSTED_NETS`** — optional list of LAN addresses/CIDRs (e.g. `192.168.1.0/24`) that skip the login. It never applies to traffic that arrived through a tunnel or reverse proxy, even though that traffic comes from a private address.
- **Locking the page** — `READ_ONLY=true` (Settings → The page → *Require signing in before anything can be changed*) lets anyone look but nobody change anything until they sign in with the password. Useful when the page is open to everyone on your network and you don't want it rearranged. **Signing in lifts the lock**, including for the setting itself, so it can always be undone from the page — there is no way to lock yourself out. It has no effect while the login is off, because there would be nothing to sign in with, and the page refuses to set it in that case.
- **`AUTH=off`** — turns the login off. Only do that if something else already protects the page.

## Activity log and two-factor
Edit mode shows recent sign-ins, failures, lockouts and changes (stored in `/config/events.jsonl`, last 500). Under **Security** you can set up an **authenticator app** (scan the QR code, confirm with your password); you get 8 one-time recovery codes. Once it's set up, the login page accepts either the password **or** a code from the app (or a recovery code) on its own. The page says so, and it only ever sends one of the two: typing in one box clears the other, so you can't accidentally fill in both (the server would use the password and ignore the code). A code alone is easier to guess than a password, so wrong codes count toward the lockout and an address that is locked out can't use a code at all. Because the password still works by itself, this is a convenience, not an extra barrier; the authenticator is there for convenience, e.g. signing in from a phone without typing the password. If you lose both the app and the codes, delete `/config/totp.json` and restart the container.

## Docker socket proxy (optional, recommended if you expose the page)

Mounting `/var/run/docker.sock` is the single biggest privilege this container has. The Docker API is the host's control plane — anything that can talk to it can start a container with the whole filesystem mounted, so socket access is effectively root on the server. The `:ro` flag on the mount does **not** help: it makes the socket *file* read-only, and Docker ignores it for API calls.

A socket proxy is a tiny container that sits in front of the socket and only passes through the calls you allow. This app then talks to the proxy over the network instead of touching the socket, and the proxy refuses everything else — so even a flaw in this app (or in anything that could reach it) can't do more than list containers.

**What this app actually calls**, so you know what to allow:

| Call | When | Needs |
|---|---|---|
| `GET /containers/json?all=1` | every scan | `CONTAINERS=1` |
| `GET /containers/<name>/json` | restarts and crashes (`DOCKER_ATTENTION`), an app's details (`DOCKER_DETAILS`). The answer includes the app's environment; this app drops it and never sends it to the page | `CONTAINERS=1` |
| `GET /containers/<name>/stats` | while the Containers window is open, or tiles show CPU, memory or network | `CONTAINERS=1` |
| `GET /containers/<name>/logs` | only with `DOCKER_LOGS=true`, when you ask for a log | `CONTAINERS=1` |
| `GET /images/json` | image age, in details and when tiles show the version | `IMAGES=1` (optional) |
| `GET /events` | with `DOCKER_ACTIVITY` (on by default) | `EVENTS=1` (optional) |
| `GET /system/df` | when you press Work it out (`DOCKER_DISK`) | `SYSTEM=1` (optional) |
| `POST /containers/<id>/start` | only with `DOCKER_CONTROLS=true` | `POST=1`, `ALLOW_START=1` |
| `POST /containers/<id>/stop` | only with `DOCKER_CONTROLS=true` | `POST=1`, `ALLOW_STOP=1` |
| `POST /containers/<id>/restart` | only with `DOCKER_CONTROLS=true` | `POST=1`, `ALLOW_RESTARTS=1` |

Nothing else: no exec, no `/info`. Without the optional ones, that part says Docker refused it and the rest works.

**Set it up on Unraid**

1. **Add the proxy.** Apps → search **docker-socket-proxy** → install the *Tecnativa* one ([tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy)). If you'd rather add it by hand: Docker → Add Container, Repository `tecnativa/docker-socket-proxy`, Network `bridge`.
2. **Give it the socket and nothing else.** Path: `/var/run/docker.sock` → `/var/run/docker.sock`, mode `ro`.
3. **Set its variables.** Every one of them defaults to off, so you only turn on what you need:
   - `CONTAINERS` = `1`
   - Leave `POST` at `0` unless you want the start/stop/restart buttons. If you do want them, set `POST=1`, `ALLOW_START=1`, `ALLOW_STOP=1`, `ALLOW_RESTARTS=1`.
   - Optional: `EVENTS`, `SYSTEM` and `IMAGES` = `1` for recent activity, disk space and image age.
   - Leave everything else (`NETWORKS`, `VOLUMES`, `EXEC`, `INFO`, `SERVICES`, `TASKS`, `SWARM`, `NODES`, `PLUGINS`, `AUTH`, `SECRETS`, `CONFIGS`, `DISTRIBUTION`, `SESSION`, `BUILD`, `COMMIT`) at `0`.
4. **Don't publish its port.** The proxy listens on 2375 inside the container. Delete the port mapping, or map it to `127.0.0.1` only. Anything that can reach port 2375 gets whatever you allowed above, with no password — the proxy has no authentication of its own, so an exposed 2375 is worse than the socket mount you were trying to avoid.
5. **Point this app at it.** On the unraid-home container:
   - **Remove** the `/var/run/docker.sock` path mapping entirely.
   - Set `DOCKER_HOST` = `tcp://docker-socket-proxy:2375` (use the proxy container's name; if name resolution doesn't work on your network, use `tcp://192.168.5.105:2375` with your server's IP and publish the port to that interface only).
6. **Restart both** and check unraid-home's log. You want `Found N containers`. If you see `Docker API 403` the proxy is refusing a call — turn on the matching variable from the table above. A 403 or 405 on a start/stop also shows up in the page as a hint.

**If you use a custom Docker network** for the two containers, they can reach each other by container name and the proxy's port never needs publishing at all. That is the tidiest setup.

**Trade-off:** the proxy is one more container to keep updated, and if it stops, the homepage shows no tiles (it degrades to an error message, it doesn't crash). The direct socket mount is simpler and is fine for a LAN-only page. Use the proxy if the page is reachable from the internet, or if you're uneasy about handing one more container root-equivalent access.

## What else is hardened

- **Response headers** on everything: a strict Content-Security-Policy (scripts only from the app itself, no framing, no plugins), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, Cross-Origin-Opener/Resource-Policy, a locked-down Permissions-Policy, `X-Robots-Tag: noindex`, and HSTS when you're on https.
- **Cross-site request protection**: changes must be `application/json`, come from the page's own origin, and the session cookie is SameSite=Lax. Requests that a browser marks as cross-site are refused. (Lax rather than Strict so that arriving from a Cloudflare Access login, or any link from another site, doesn't drop your session and send you back to the login page; the origin check and the JSON requirement are what actually stop cross-site writes.)
- **`ALLOWED_HOSTS`** (optional) — only answer to the host names you list; blocks DNS-rebinding tricks.
- **Connection limits**: header size and timeouts are capped, request bodies and uploads are size-limited (uploads are checked by their real file signature), and only generated file names can be read from `/config/backgrounds`.
- **Container**: the Unraid template adds `--security-opt=no-new-privileges`. If you want a read-only root filesystem too, add `--read-only --tmpfs /tmp` to Extra Parameters (the app only writes to `/config`).
- **Docker socket**: mounting it gives a container a lot of power even with `:ro` (that flag doesn't restrict the API). By default this app only reads (see the table above); with `DOCKER_CONTROLS=true` it also calls start / stop / restart. For belt-and-braces, run [tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy) with `CONTAINERS=1` and everything else off, and point `DOCKER_HOST` at it instead of mounting the socket.
- **Keep `/config` private.** It holds the password hash, the session signing key and the encrypted 2FA secret, all mode 600, and it is also where the optional `server-home.env` settings file is read from. Anyone who can **write** into that folder can turn the login off, so don't put the appdata share on an SMB/NFS export that allows guest or public writes. Unraid's default `appdata` share (export off, or private) is fine.
- **Don't** forward a router port straight to this app; use the tunnel. If you do, the app treats traffic from public addresses as remote (Remote URLs only, no edits), but you lose Cloudflare's protections.
- Keep the image updated; the build runs on every push, and Unraid's Docker tab shows when an update is ready.
