# Troubleshooting

- **Page says login required / I lost the password:** delete `/config/auth.json` and restart; a new password is printed in the log. Set `PASSWORD` to choose your own.
- **Lost the authenticator and recovery codes:** sign in with the password, or delete `/config/totp.json` and restart.
- **Locked out:** wait for the lockout (15 min by default), or sign in with the correct password, which still works.
- **Edit button missing:** you're reaching the page through a tunnel/proxy (edits are LAN-only) or `READ_ONLY=true`.
- **A container isn't shown:** it may be hidden (Edit mode → *Show*), or `ONLY_WITH_WEBUI=true` and it has no web UI.
- **Wrong link or port:** set the container's *WebUI* in its Unraid template, or edit the tile's link.
- **No update badges:** the update-status file isn't mapped, or its format differs on your Unraid version; the Monitoring panel in Edit mode says which.
- **Status dot red for an app that works:** the dot tests the *Remote URL* from this container; check the tunnel route, DNS and NPM host for that name.
- **"Couldn't reach the homepage just now" (or, in older versions, Firefox's "NetworkError when attempting to fetch resource"):** a request got no answer at all. Usually the container was restarting or the connection dropped for a moment; the page tries again by itself. If it keeps happening while the server is fine, a browser extension (an ad, tracker or script blocker such as uBlock Origin, NoScript or Privacy Badger) is probably blocking the page's own requests: allow your homepage's address in it.
- **Page keeps jumping in Edit mode:** make sure you're on the latest image (automatic refresh is off while editing).
- **Test alert fails with "Gmail refused the login":** Gmail never accepts your normal Google password here. Turn on 2-Step Verification, then create an app password at **[myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords)** and paste the 16-character code into `NOTIFY_SMTP_PASSWORD`. (That page only exists once 2-Step Verification is on, and a Workspace admin can disable it for managed accounts.)
- **Nginx Proxy Manager says "HTTP 405" or "HTTP 404":** `NPM_URL` is not pointing at NPM's admin API. It must be the address you open NPM's own admin page on — its port **81** inside the container, which Unraid templates usually publish as `:7818` — not the port NPM serves your proxied sites on (80/443) and not a hostname that goes back through the proxy. A 401 instead means the address is right and `NPM_USER` / `NPM_PASSWORD` are wrong.
- **Container log:** Docker tab → unraid-home → Logs shows failed logins, lockouts, NPM/Cloudflare changes and any settings warnings.
