# Installing and updating

## Requirements

- **Unraid** with Docker enabled (any recent 6.x or 7.x). It also runs on any Docker host, but update badges and the Unraid-template features assume Unraid.
- **Access to the Docker socket** (`/var/run/docker.sock`, mounted read-only) or a socket proxy via `DOCKER_HOST`.
- A **GitHub account** if you build the image with the included workflow (recommended), or any machine with Docker to build it by hand.
- For internet access (all optional): a **domain on Cloudflare**, a **Cloudflare Tunnel** (cloudflared) and, if you want automatic proxy hosts, **Nginx Proxy Manager**. If these already work, the app only needs your domain (and NPM's login for the Proxies page); see [What's needed if you already have a tunnel](internet-access.md#already-have-a-tunnel-or-another-way-in).
- A browser from the last few years. Installing as an app and the service worker need https (your tunnel domain provides it).

## From Community Applications (easiest)

Unraid-Home is available in **Unraid's Community Applications**:

1. Open the **Apps** tab on your Unraid server and search for **Unraid-Home**.
2. Click **Install**. The template is filled in already, with the image `ghcr.io/rcodehub/unraid-home:latest`.
3. Check the port (default **8484**) and the folder mappings (see [Folder mappings](#folder-mappings) below), then **Apply**.
4. Open `http://<server-ip>:8484`. Everything else is set on the homepage's **Settings** page.

Updates then show up on the **Docker** tab like any other app.

The steps below are only needed if you'd rather build the image yourself or add the container by hand.

## Building it yourself (optional)

### 1. Get an image

**Option A: GitHub.** Push this folder to a GitHub repository. The workflow in `.github/workflows/build.yml` runs the tests and builds `ghcr.io/<your-username>/unraid-home:latest` on every push to `main` (it also publishes `:<commit>` tags, and `:1.0.0` / `:1.0` when you push a tag like `v1.0.0`). In the repository's *Packages* settings make the package **public** (or log Unraid into ghcr.io). Updates then work from the Docker tab like any other app.

**Option B: build on the server.** Copy the folder to e.g. `/mnt/user/appdata/unraid-home-src`, then in the Unraid terminal:

```
docker build -t unraid-home:latest /mnt/user/appdata/unraid-home-src
```

Use `unraid-home:latest` as the Repository below. Unraid shows the update status as "not available" because there is no registry to check.

### 2. Add the container

1. Edit `unraid/unraid-home.xml` and set `<Repository>` (and `<TemplateURL>` if you host the template yourself) to your image.
2. Copy it to the flash drive as `/boot/config/plugins/dockerMan/templates-user/my-unraid-home.xml` (Unraid only lists user templates whose names start with `my-`).
3. **Docker → Add Container**, choose **my-unraid-home** from the Template dropdown, check the port (default **8484**) and the folder mappings, and **Apply**. Everything else is set afterwards on the homepage's Settings page.

Without the template:

```
docker run -d --name unraid-home --restart unless-stopped \
  -p 8484:8080 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v /mnt/user/appdata/unraid-home:/config \
  -v /boot/config/plugins/dockerMan/templates-user:/templates:ro \
  -v /var/lib/docker/unraid-update-status.json:/unraid-update-status.json:ro \
  -v /mnt/user:/mnt/user:ro -v /mnt/cache:/mnt/cache:ro \
  ghcr.io/rcodehub/unraid-home:latest
```

(Use `unraid-home:latest` instead if you built the image on the server.)

Open `http://<server-ip>:8484`.

## Folder mappings

| Container path | Mode | Needed? | Purpose |
|---|---|---|---|
| `/var/run/docker.sock` | read-only | **yes** | Discover containers |
| `/config` (e.g. `/mnt/user/appdata/unraid-home`) | read-write | **yes** | All settings, password hash, 2FA, themes, uploaded images, activity log, visitor history |
| `/templates` (`/boot/config/plugins/dockerMan/templates-user`) | read-only | no | Hover summaries from each app's Unraid template Overview text |
| `/unraid-update-status.json` (`/var/lib/docker/unraid-update-status.json`) | read-only | no | "Update available" badges |
| `/mnt/user`, `/mnt/cache` | read-only | no | Array and cache usage in the stats strip |

## Updating and versions

- **Image update:** Docker tab → *Check for Updates* → *Update*. Your data is in `/config` and is untouched. (Building the image yourself: push to GitHub and wait for the Actions run to turn green first.)
- **Template changes do not reach existing containers.** Unraid keeps your saved copy of the template (`/boot/config/plugins/dockerMan/templates-user/`). New settings added by an update won't appear in the form; either add the variable by hand (*Add another Path, Port, Variable…*) or remove the saved template and add the container again from Community Applications (or the GitHub template), then re-enter your values. Settings made on the page are never affected.
- **Releases:** `git tag v1.0.0 && git push --tags` additionally publishes `:1.0.0` and `:1.0` images; pin to one of those if you don't want `latest`. Dependabot keeps the base image and workflow actions current.
- `npm test` runs an end-to-end suite (no dependencies) against mock Docker, NPM, Cloudflare and mail servers; CI runs it before every image build.
