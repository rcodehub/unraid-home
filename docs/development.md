# Developing and publishing

Needs Node 18+. `npm test` runs the test suite. In one terminal `npm run mock` (fake Docker with sample Unraid containers), in another `npm run dev`, then open http://localhost:8080. On Windows, run these under WSL since the mock uses a unix socket.

**Project layout**

| Folder | What's in it |
|---|---|
| `src/` | The server: `server.js` (entry point) and its modules — settings (`options.js`, `envfile.js`), sign-in (`security.js`, `totp.js`, `qr.js`), alerts (`notify.js`, `smtp.js`), history (`analytics.js`, `events.js`), Cloudflare and NPM (`cloudflare.js`, `npm.js`), checks and stats (`uptime.js`, `updates.js`, `stats.js`, `summaries.js`, and `insights.js` for what Docker knows about usage, problems and activity) |
| `public/` | What the browser loads: `index.html`, `login.html`, the icon and manifest, and `sw.js` (the service worker has to sit at the top so it covers the whole site) |
| `public/js/` | The page's scripts, one per panel (`app.js` is the main one) |
| `public/css/` | `style.css` |
| `public/pwa/` | App icons for installing the page |
| `test/` | The end-to-end tests |
| `dev/` | Mock Docker, NPM, Cloudflare and mail servers used by the tests and `npm run dev` |
| `extension/` | The Unraid Home Bookmarks browser extension (Chrome and Firefox) |
| `unraid/` | The Unraid template |

The image only contains `package.json`, `src/`, `public/` and `extension/` (the bookmarks extension, offered as a download on the page).

## Releases and Community Applications

Every push to `main` that passes the tests and publishes the image also creates a GitHub release, tagged `build-<run number>`, with the newest section of `CHANGELOG.md` as its notes. The [Unraid-CA-Apps](https://github.com/rcodehub/Unraid-CA-Apps) repository reads the latest release every few hours and copies `unraid/unraid-home.xml` and `icon.png`, as they are at that release, into Community Applications. Nothing in this repository needs a token for that. Keep the template complete in the repo (including `<Changes>`), since it's copied as committed. The `bookmarks-extension` release holds the browser extension and is never marked as the latest.

Each publish is also scanned for known vulnerabilities with [Trivy](https://github.com/aquasecurity/trivy-action). The findings (with fixes available, medium severity and up) are listed under the repository's **Security → Code scanning**. The scan only reports; it never stops a publish.

## Publishing to Docker Hub (optional)

The workflow always publishes to GitHub's registry (ghcr.io). To also publish the same image to [Docker Hub](https://hub.docker.com) (`docker.io/<you>/unraid-home`):

1. Create a Docker Hub account and, under *Account settings → Personal access tokens*, a token with **Read & Write** access.
2. In your GitHub repository go to *Settings → Secrets and variables → Actions → New repository secret* and add `DOCKERHUB_USERNAME` (your Docker Hub user name) and `DOCKERHUB_TOKEN` (the token).
3. Push to `main` (or a `v*` tag). The workflow detects the secrets and pushes `latest`, the commit and version tags to both registries. Without the secrets it only publishes to ghcr.io, as before.
4. Docker Hub creates the repository on the first push and makes it **public** by default; check it under *Repositories*. Optionally paste the README into the repository's description.
5. In the Unraid template use `<you>/unraid-home:latest` as the Repository (no `ghcr.io/` prefix). Docker Hub is Unraid's default registry, so it also shows up in Unraid's search. To list the app in Unraid's Community Apps store, submit the template through the [Community Applications process](https://forums.unraid.net/topic/38582-plug-in-community-applications/) (an Unraid forum account and a template repository are required).

Note: anonymous Docker Hub pulls are rate limited, which doesn't matter for a single server; ghcr.io has no such limit.
