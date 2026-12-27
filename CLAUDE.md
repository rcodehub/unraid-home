# Working on unraid-home

A self-populating homepage for Unraid: it discovers Docker containers and shows them as tiles, with themes, alerts, uptime and update status, Nginx Proxy Manager and Cloudflare Tunnel automation, and a bookmarks browser extension. User documentation is in `README.md` and `docs/`; `docs/development.md` describes the layout.

## Commands
- `npm test`: the whole suite (`node --test test/app.test.js`, about 40 s). It starts real servers against the mocks in `dev/` (Docker on a unix socket, NPM, Cloudflare, SMTP). Run it before and after every change; all tests must pass.
- `npm run mock` in one terminal, `npm run dev` in another, then http://localhost:8080. On Windows use WSL (the Docker mock is a unix socket).
- `node --check <file>` on any JS file you edit.

## Rules
- **No npm dependencies.** Node 18+ built-ins only, on the server, in the page and in the extension. Write the small thing yourself (see `src/zip.js`, `src/qr.js`, `src/totp.js`).
- **Secrets never reach the browser or the logs**: passwords (stored only as a hash), API tokens, NPM and Cloudflare credentials, SMTP passwords. The page gets what it needs to show, nothing more. Container network details (`netOf`) stay on the server.
- **Home network vs internet.** `client(req)` in `src/security.js` decides. The internet view always needs sign-in and shows less: no version numbers, no home-network addresses unless signed in and allowed. Anything new that reveals information needs a decision about both views, and a test.
- **Settings** go through `src/options.js`: a value saved on the page overrides the environment variable, which overrides the default. Template-only settings are read-only on the page. A new setting needs an entry there, in `docs/settings.md`, and in `unraid/unraid-home.xml` if it belongs in the template.
- **Never act on the internet unasked.** Nothing creates a proxy host, DNS record or tunnel route for an app the user hasn't chosen. Automatic creation respects hidden apps, "no proxy", the auto-create tick and the homepage's own container (never put on the internet automatically, never removed by Remove all).
- **Never delete what you can't explain.** Removal from NPM or Cloudflare is always asked for and names the addresses first.
- Keep the code style of the file you're in: plain functions, `const`, short comments that explain why. Front-end panels are one file each in `public/js/`; DOM is built with the `el()` helper, never from HTML strings with data in them (only fixed icon SVGs use `innerHTML`).

## Tests
- Every user-visible change and every bug fix gets a test in `test/app.test.js`. Tests share mock servers; a test that changes shared state (NPM hosts, options) cleans up or runs on its own server with its own `CONFIG_DIR` and port.
- Extension code (`extension/sync.js`) is tested by loading it in `node:vm` with a stub `chrome`/`browser` object.
- For page changes, also look at the page in a browser (headless Chrome is fine), not just the test result.

## Versions, changelog, docs
- Bump `package.json` for each release (shown in the page footer). The extension has its own version: `extension/manifest.json` and `extension/manifest.firefox.json` must always match (a test checks).
- `CHANGELOG.md`: newest first, **one section per date**; releases on the same date are merged into one section headed with the newest version. Write for users and keep it short: one line per change saying what they can now do or what was fixed. How it works goes in `docs/`, not here. Always keep what someone must know before updating.
- `unraid/unraid-home.xml` `<Changes>`: the newest three dates only, even shorter, then the *Earlier* lines and the link to the changelog. Drop the oldest date when adding one.
- `README.md` is an introduction: new features get a few words in an existing bullet, details go in `docs/`.
- A test checks the lengths of all three; shorten the text rather than raising a limit.
- Update the matching page in `docs/` with any behaviour change. Docs use plain language and say what the user sees and does.

## Bookmarks extension
- One code base for Chrome and Firefox (MV3, `api = globalThis.browser || globalThis.chrome`). `manifest.json` is Chrome's; `manifest.firefox.json` becomes `manifest.json` in the `.xpi`.
- It only syncs on the home network and must never empty the user's folder on a bad or partial response.
- Firefox: host permissions can't include a port; keep the explicit `content_security_policy` (the default one upgrades http to https and breaks LAN fetches); `update_url` points at the `updates.json` that `.github/workflows/extension.yml` publishes.
- The server builds the downloads (`/downloads/unraid-home-bookmarks.zip` and `.xpi`) from `extension/` on the fly; the image copies `extension/`.

## Publishing
- Pushing to `main` (or a `v*` tag) runs `.github/workflows/build.yml` (tests, then the image on ghcr.io, then, for `main`, a GitHub release tagged `build-<run number>` with the newest CHANGELOG section as notes, and a Trivy scan of the published image whose findings go to the Security tab → Code scanning) and `extension.yml` (extension files on the `bookmarks-extension` release, which must stay marked not-latest). Check that the runs succeeded after a push.
- Third-party actions that see the image or the repo (`aquasecurity/trivy-action`) are pinned to a full commit SHA with the version in a comment, never a tag; Dependabot proposes updates.
- Community Applications: rcodehub/Unraid-CA-Apps pulls `unraid/unraid-home.xml` and `icon.png` from the **latest release's tag** (its "Pull app templates" workflow, every 3 hours or on demand), and sets `<Date>`, `<TemplateURL>` and `<Icon>` itself. No token or secret is needed here. So the template in the repo must be complete as committed, `<Changes>` included.
