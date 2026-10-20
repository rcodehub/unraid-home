'use strict';
/*
 * Host stats for the header strip: CPU, memory, load, temperature, uptime and disk space.
 * Inside a container /proc and /sys show the host's numbers, so no special access is needed for those.
 * Disk space needs the folder mapped in (read-only is fine), e.g. /mnt/user -> /mnt/user.
 */
const fs = require('fs');
const os = require('os');

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

function cpuTimes() {
  const line = read('/proc/stat').split('\n')[0] || '';
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  if (n.length < 5 || n.some((x) => !Number.isFinite(x))) return null;
  const idle = n[3] + (n[4] || 0);
  return { idle, total: n.reduce((a, b) => a + b, 0) };
}

function temperature() {
  const temps = [];
  try {
    for (const h of fs.readdirSync('/sys/class/hwmon')) {
      const base = `/sys/class/hwmon/${h}`;
      const name = read(`${base}/name`).trim();
      if (!/coretemp|k10temp|zenpower|cpu|soc|acpitz|thermal/i.test(name)) continue;
      for (const f of fs.readdirSync(base)) {
        if (!/^temp\d+_input$/.test(f)) continue;
        const v = Number(read(`${base}/${f}`)) / 1000;
        if (v > 0 && v < 150) temps.push(v);
      }
    }
  } catch { /* no hwmon */ }
  if (!temps.length) {
    try {
      for (const z of fs.readdirSync('/sys/class/thermal')) {
        if (!z.startsWith('thermal_zone')) continue;
        const v = Number(read(`/sys/class/thermal/${z}/temp`)) / 1000;
        if (v > 0 && v < 150) temps.push(v);
      }
    } catch { /* none */ }
  }
  return temps.length ? Math.round(Math.max(...temps)) : null;
}

module.exports = function createStats({ disks }) {
  let last = cpuTimes();
  let cpu = null;
  let lastAt = Date.now();
  // Warm up so the first page load already has a CPU figure.
  setTimeout(() => sample(), 500).unref();

  function sample() {
    const now = Date.now();
    const cur = cpuTimes();
    if (cur && last && now - lastAt >= 400 && cur.total > last.total) {
      cpu = Math.round((1 - (cur.idle - last.idle) / (cur.total - last.total)) * 100);
      last = cur; lastAt = now;
    } else if (cur && !last) { last = cur; lastAt = now; }

    const mem = {};
    for (const l of read('/proc/meminfo').split('\n')) {
      const m = /^(MemTotal|MemAvailable):\s+(\d+)/.exec(l);
      if (m) mem[m[1]] = Number(m[2]) * 1024;
    }
    const total = mem.MemTotal || os.totalmem();
    const avail = mem.MemAvailable != null ? mem.MemAvailable : os.freemem();
    const up = Number((read('/proc/uptime').split(' ')[0])) || os.uptime();

    const dsk = [];
    for (const d of disks) {
      try {
        const s = fs.statfsSync(d.path);
        const tot = s.blocks * s.bsize, free = s.bavail * s.bsize;
        if (tot > 0) dsk.push({ label: d.label, totalBytes: tot, usedBytes: tot - free, usedPct: Math.round(((tot - free) / tot) * 100) });
      } catch { /* not mapped */ }
    }
    return {
      cpu, cores: os.cpus().length, load: os.loadavg().map((x) => Math.round(x * 100) / 100),
      mem: { totalBytes: total, usedBytes: total - avail, usedPct: Math.round(((total - avail) / total) * 100) },
      tempC: temperature(), uptimeSec: Math.round(up), disks: dsk,
    };
  }

  return { sample };
};

// "Array=/mnt/user,Cache=/mnt/cache"  ->  [{label, path}]
module.exports.parseDisks = (spec) => {
  const out = [];
  for (const part of String(spec || '').split(',')) {
    const t = part.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    const p = i > 0 ? t.slice(i + 1).trim() : t;
    const label = (i > 0 ? t.slice(0, i) : p.split('/').filter(Boolean).pop() || p).trim().slice(0, 30);
    if (p.startsWith('/')) out.push({ label, path: p });
  }
  return out;
};
