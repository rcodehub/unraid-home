'use strict';
/*
 * "Update available" badges, read from the file Unraid itself keeps (/var/lib/docker/unraid-update-status.json).
 * Map it into the container read-only, e.g. -v /var/lib/docker/unraid-update-status.json:/unraid-update-status.json:ro
 * Entries look like { "repo/image:tag": { "local": "sha256:..", "remote": "sha256:..", "status": "true" | "false" | "undef" } }
 * where status "false" means Unraid found a newer image.
 */
const fs = require('fs');

module.exports = function createUpdates({ file }) {
  let cache = { at: 0, map: new Map(), ok: false };

  const norm = (img) => {
    let s = String(img || '').toLowerCase().split('@')[0];
    s = s.replace(/^docker\.io\//, '').replace(/^library\//, '');
    return /:[^/]+$/.test(s) ? s : `${s}:latest`;
  };

  function load() {
    if (Date.now() - cache.at < 30e3) return cache;
    const map = new Map();
    let ok = false;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      ok = true;
      for (const [k, v] of Object.entries(j || {})) {
        if (v && typeof v === 'object') map.set(norm(k), String(v.status).toLowerCase() === 'false');
      }
    } catch { /* file not mapped (or unreadable): no badges */ }
    cache = { at: Date.now(), map, ok };
    return cache;
  }

  return {
    available: () => load().ok,
    has: (image) => { const m = load().map; return m.get(norm(image)) === true; },
  };
};
