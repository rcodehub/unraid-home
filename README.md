# Server Home (unraid-home)

A self-populating homepage for your [Unraid](https://unraid.net) server. It finds every Docker container and shows each one as a tile with the right link, icon and status — no config files to write.

> **Built entirely by AI** (Claude, by Anthropic). It has been tested, but not in every situation. Before you expose it to the internet, do your own due diligence: keep the login on, use a strong password and 2FA, and check your Cloudflare, proxy and firewall settings. You run it at your own risk.

## What it does

- **Finds your apps by itself.** Tiles appear and disappear as containers come and go, with links and icons taken from your Unraid templates.
- **Make it yours.** Rename, regroup, hide and pin tiles, add your own links and pages, pick from ten themes or build your own — all from the page, no files to edit.
- **Keeps an eye on things.** Status dots, *Update available* badges, server stats, and alerts by ntfy, Gotify, Discord, webhook or email.
- **Safe to open to the internet.** A login (with optional authenticator app), lockouts, country filters, and a reduced view for visitors from outside.
- **Sees who's knocking.** A security checklist, who's locked out, who signed in from outside, and a history of every visit, sign-in and blocked request; click any address to see who it belongs to.
- **Internet access made easy (optional).** Manages your Nginx Proxy Manager proxy hosts for you, and can set up the Cloudflare side of a new tunnel.
- **Bookmarks.** Download your apps as a bookmarks file, or let the browser extension keep a bookmarks folder up to date.

One small Node.js process, no database and no dependencies; everything it stores lives in one folder, `/config`.

## Install

Unraid-Home is in **Unraid's Community Applications**:

1. Open the **Apps** tab and search for **Unraid-Home**.
2. Click **Install**, check the port (default **8484**), and **Apply**.
3. Open `http://<server-ip>:8484`.

Updates show up on the Docker tab like any other app. To build the image yourself, run it without Unraid, or see what each folder mapping is for, read **[Installing and updating](docs/install.md)**.

## First start

1. **Get the password.** Unless you set one in the template, a password is generated and printed **once** in the container's log (Docker tab → Unraid-Home → Logs). Write it down.
2. **Open the page.** Your containers are already there. On your home network you don't need to sign in.
3. **Tidy up.** Click **Edit** to rename, regroup, hide or pin tiles, and **Settings** for everything else. Every setting is explained right there on the page.

## Bookmarks extension

The **Unraid Home Bookmarks** extension keeps a bookmarks folder of your apps up to date by itself while you're on your home network.

**⬇ Download: [Chrome / Edge / Brave](https://github.com/rcodehub/unraid-home/releases/download/bookmarks-extension/unraid-home-bookmarks.zip) · [Firefox](https://github.com/rcodehub/unraid-home/releases/download/bookmarks-extension/unraid-home-bookmarks.xpi)** — or use the *Bookmarks extension* link at the bottom of your homepage.

- **Chrome, Edge, Brave:** unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the unzipped folder.
- **Firefox:** the extension isn't signed by Mozilla, so it installs in **Firefox Developer Edition, Nightly or ESR** (and LibreWolf or Waterfox) after setting `xpinstall.signatures.required` to `false` in `about:config`. Regular Firefox can load it temporarily from `about:debugging`.

Then enter your homepage's address in the extension's **Settings**. [Step by step](docs/using.md#browser-bookmark-sync-extension).

## Reaching your apps from outside

The recommended setup is a **Cloudflare Tunnel** in front of **Nginx Proxy Manager**: nothing is opened on your router, and each app gets an address like `https://sonarr.example.com`. Put **Cloudflare Access** in front as well; the built-in login is a second layer, not a replacement.

- **Already have a working tunnel?** Just set your **main domain** on the Settings page, and add your Nginx Proxy Manager login if you want the Proxies page. None of the Cloudflare settings are needed.
- **Starting from scratch?** The app can also add the Cloudflare tunnel route and DNS record for you.

Step by step: **[Reaching your apps from the internet](docs/internet-access.md)**.

## Good to know

- **Home network vs internet.** From home you see everything and can edit. Visitors through the internet must sign in and only see apps that are really shared; editing is home-only.
- **Your data** is all in `/config` (`/mnt/user/appdata/unraid-home`). Back that folder up — Unraid's appdata backup does.
- **Forgot the password?** Stop the container, delete `auth.json` in that folder and start it again; a new one is printed in the log.
- **Docker access.** By default the app only *reads* the container list. Start/stop buttons are off unless you turn them on. A [socket proxy](docs/security.md#docker-socket-proxy-optional-recommended-if-you-expose-the-page) limits it further.

## Documentation

| Guide | What's in it |
|---|---|
| [Installing and updating](docs/install.md) | Requirements, Community Applications, building it yourself, folder mappings, updates |
| [Using the homepage](docs/using.md) | How apps are found, editing tiles and groups, themes, labels, pages, bookmarks and the extension, container controls |
| [Settings](docs/settings.md) | How the Settings page works and every setting with its default |
| [Status, alerts and visitor history](docs/monitoring.md) | Status dots, update badges, stats, alerts and email, the Visitors panel, address details |
| [Reaching your apps from the internet](docs/internet-access.md) | What's needed if you already have a tunnel, setting one up from scratch, the Proxies page (Nginx Proxy Manager), the internet view |
| [Security](docs/security.md) | Login, sessions, lockouts, two-factor, the Docker socket proxy, hardening |
| [Troubleshooting](docs/troubleshooting.md) | Common problems and fixes |
| [Developing and publishing](docs/development.md) | Running it on a PC, project layout, tests, Docker Hub |

What changed in each version: [CHANGELOG](CHANGELOG.md). Licence: [MIT](LICENSE).
