'use strict';
/*
 * What Docker knows beyond the container list: CPU, memory and network per app, restarts and crashes, image
 * age, disk space, recent activity, and one app's details and log. Everything here only reads.
 *
 * Nothing runs unless it is needed: usage is measured when a page asks for it, the activity stream is only open
 * while that option is on. A container's inspect data includes its environment (passwords, keys): only the few
 * fields picked out below ever leave this file.
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const USAGE_EVERY = 8000; // ms between measurements while someone is looking
const INSPECT_EVERY = 60e3;
const AT_ONCE = 6;
const KEEP = 300; // activity entries

async function eachLimited(list, fn) {
  const queue = list.slice();
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

// One stats reading, boiled down to counters.
function reading(s) {
  if (!s || !s.cpu_stats || !s.memory_stats || s.memory_stats.usage === undefined) return null; // stopped meanwhile
  const m = s.memory_stats, ms = m.stats || {};
  // Files Linux keeps cached aren't really in use; `docker stats` leaves them out too.
  const cached = ms.inactive_file !== undefined ? ms.inactive_file : ms.total_inactive_file || 0;
  let rx = null, tx = null; // host networking has no counters of its own
  for (const n of Object.values(s.networks || {})) { rx = (rx || 0) + n.rx_bytes; tx = (tx || 0) + n.tx_bytes; }
  return { at: Date.parse(s.read) || Date.now(), cpu: s.cpu_stats.cpu_usage.total_usage, sys: s.cpu_stats.system_cpu_usage, mem: Math.max(0, m.usage - cached), rx, tx };
}

// Two readings -> what happened in between. CPU is a share of the whole server, like the CPU figure at the top.
function between(a, b) {
  const out = { cpu: null, mem: b.mem, rx: null, tx: null };
  if (!a || b.at <= a.at) return out;
  const secs = (b.at - a.at) / 1000;
  if (b.sys > a.sys && b.cpu >= a.cpu) out.cpu = Math.min(100, Math.round((b.cpu - a.cpu) / (b.sys - a.sys) * 1000) / 10);
  if (b.rx !== null && a.rx !== null && b.rx >= a.rx) { out.rx = Math.round((b.rx - a.rx) / secs); out.tx = Math.max(0, Math.round((b.tx - a.tx) / secs)); }
  return out;
}

// 0 = finished, 130/137/143 = told to stop (Ctrl-C, kill, stop). 137 is also what running out of memory gives.
const STOPPED_ON_PURPOSE = new Set([0, 130, 137, 143]);

/*
 * What is wrong with one app, or null. `x` is the inspect summary, missing when Docker wouldn't give it. The key
 * changes when it goes wrong again, so ignoring a problem ignores this one and not the next.
 */
function problemOf(a, x, now) {
  const p = (kind, level, text, mark) => ({ id: a.id, name: a.name, kind, level, text, key: `${a.id}|${kind}|${mark || ''}` });
  if (a.state === 'restarting') return p('loop', 'bad', 'keeps restarting', '');
  if (a.state === 'exited' || a.state === 'dead') {
    if (x && x.oom) return p('oom', 'bad', 'stopped because it ran out of memory', x.finished);
    const m = /^Exited \((\d+)\)/.exec(a.status || '');
    const code = x ? x.exitCode : m ? Number(m[1]) : 0;
    if (a.state === 'dead' || !STOPPED_ON_PURPOSE.has(code)) return p('crash', 'bad', `stopped with an error (code ${code})`, x && x.finished);
    return null;
  }
  if (a.health === 'unhealthy') return p('unhealthy', 'bad', 'is unhealthy', x && x.started);
  if (a.state === 'running' && x && x.restarts >= 3 && now - Date.parse(x.started) < 24 * 3600e3) return p('restarts', 'warn', `has restarted ${x.restarts} times by itself`, x.restarts);
  return null;
}

/*
 * Raw events -> lines worth reading, newest first. Whatever happens to one app within two minutes belongs
 * together: updating it is stop, remove, create, start, and should say "updated" once.
 */
function tellActivity(raw) {
  const open = new Map(), out = [];
  for (const e of raw) {
    let c = open.get(e.name);
    if (!c || e.t - c.last > 120e3) { c = { name: e.name, last: e.t, n: {}, code: 0, end: '' }; open.set(e.name, c); out.push(c); }
    c.last = e.t; c.n[e.what] = (c.n[e.what] || 0) + 1;
    if (e.what === 'die') c.code = e.code || 0;
    if (e.what === 'die' || e.what === 'start' || e.what === 'destroy') c.end = e.what;
  }
  return out.map((c) => {
    const n = c.n;
    let text, level = '';
    if (n.oom) { text = 'Ran out of memory'; level = 'bad'; }
    else if (n.create) text = n.destroy ? 'Updated or changed' : 'Added';
    else if (n.destroy) text = 'Removed';
    else if (n.die && c.end === 'start') { text = n.die >= 3 ? `Restarted ${n.die} times` : 'Restarted'; if (n.die >= 3) level = 'warn'; }
    else if (n.die) { const bad = !STOPPED_ON_PURPOSE.has(c.code); text = bad ? `Stopped with an error (code ${c.code})` : 'Stopped'; if (bad) level = 'bad'; }
    else if (n.unhealthy) { text = 'Became unhealthy'; level = 'warn'; }
    else text = 'Started';
    return { name: c.name, t: c.last, text, level };
  }).sort((a, b) => b.t - a.t);
}

// Docker's disk report, in the older and the newer (API 1.52) shape.
function tellDisk(d) {
  const sum = (l, f) => (l || []).reduce((n, x) => n + Math.max(0, f(x) || 0), 0);
  const row = (id, label, size, unused) => ({ id, label, size, unused });
  if (d.ImageUsage || d.VolumeUsage) {
    const r = (id, label, u) => row(id, label, (u && u.TotalSize) || 0, (u && u.Reclaimable) || 0);
    return [r('images', 'Images', d.ImageUsage), r('containers', 'Containers', d.ContainerUsage), r('volumes', 'Volumes', d.VolumeUsage), r('build', 'Build cache', d.BuildCacheUsage)];
  }
  const vol = (v) => (v.UsageData ? v.UsageData.Size : 0);
  return [
    row('images', 'Images', d.LayersSize || 0, sum((d.Images || []).filter((i) => i.Containers === 0), (i) => i.Size - Math.max(0, i.SharedSize || 0))),
    row('containers', 'Containers', sum(d.Containers, (c) => c.SizeRw), sum((d.Containers || []).filter((c) => c.State !== 'running'), (c) => c.SizeRw)),
    row('volumes', 'Volumes', sum(d.Volumes, vol), sum((d.Volumes || []).filter((v) => v.UsageData && v.UsageData.RefCount === 0), vol)),
    row('build', 'Build cache', sum(d.BuildCache, (b) => b.Size), sum((d.BuildCache || []).filter((b) => !b.InUse), (b) => b.Size)),
  ];
}

// Without a terminal, Docker wraps each piece of log in an 8-byte header: stream, 0, 0, 0, length.
function plainLog(buf) {
  const parts = [];
  let i = 0;
  while (i + 8 <= buf.length && buf[i] <= 2 && !buf[i + 1] && !buf[i + 2] && !buf[i + 3]) { const n = buf.readUInt32BE(i + 4); parts.push(buf.subarray(i + 8, i + 8 + n)); i += 8 + n; }
  // eslint-disable-next-line no-control-regex
  return (i ? Buffer.concat(parts) : buf).toString('utf8').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
}

module.exports = function insights({ request, options, configDir, activityOn }) {
  const enc = encodeURIComponent;

  /* ---- CPU, memory, network ---- */
  let last = new Map(), usage = new Map(), usageAt = 0, measuring = null;
  async function measure(apps) {
    const names = apps.filter((a) => a.state === 'running').map((a) => a.id);
    const once = async () => {
      const now = new Map();
      await eachLimited(names, async (n) => { try { const r = reading(await request(`/containers/${enc(n)}/stats?stream=false&one-shot=true`)); if (r) now.set(n, r); } catch { /* gone, or not allowed */ } });
      usage = new Map([...now].map(([n, r]) => [n, between(last.get(n), r)]));
      last = now; usageAt = Date.now();
    };
    // Speeds need two readings; after a pause the old one says nothing about now.
    if (Date.now() - usageAt > 60e3) { last = new Map(); await once(); await new Promise((r) => setTimeout(r, 1500)); }
    await once();
  }
  // Start a measurement if the last one is getting old. Await it for fresh figures, or read usageOf() meanwhile.
  function refreshUsage(apps) {
    if (!measuring && Date.now() - usageAt >= USAGE_EVERY) measuring = measure(apps).catch(() => {}).finally(() => { measuring = null; });
    return measuring || Promise.resolve();
  }
  const usageOf = (id) => (Date.now() - usageAt < 60e3 ? usage.get(id) || null : null);

  /* ---- restarts and crashes ---- */
  let looked = new Map(), lookedAt = 0, looking = null;
  const summary = (j) => ({ restarts: j.RestartCount || 0, oom: !!(j.State && j.State.OOMKilled), exitCode: (j.State && j.State.ExitCode) || 0, started: (j.State && j.State.StartedAt) || '', finished: (j.State && j.State.FinishedAt) || '' });
  function refreshProblems(apps) {
    // A changed state is looked at straight away, everything else once a minute.
    const changed = apps.some((a) => { const x = looked.get(a.id); return !x || x.state !== a.state; });
    if (!looking && (changed ? Date.now() - lookedAt > 5000 : Date.now() - lookedAt > INSPECT_EVERY)) {
      looking = (async () => {
        const next = new Map();
        await eachLimited(apps, async (a) => { try { next.set(a.id, { state: a.state, ...summary(await request(`/containers/${enc(a.id)}/json`)) }); } catch { /* judged by the list alone */ } });
        looked = next; lookedAt = Date.now();
      })().finally(() => { looking = null; });
    }
    return looking || Promise.resolve();
  }
  const problems = (apps) => apps.filter((a) => !a.self).map((a) => { const x = looked.get(a.id); return problemOf(a, x && x.state === a.state ? x : null, Date.now()); }).filter(Boolean);

  /* ---- image age ---- */
  let images = new Map(), imagesAt = 0, imaging = null;
  function refreshImages() {
    if (!imaging && Date.now() - imagesAt > 10 * 60e3) {
      imagesAt = Date.now();
      imaging = request('/images/json').then((l) => { images = new Map(l.map((i) => [i.Id, i.Created * 1000])); }).catch(() => {}).finally(() => { imaging = null; });
    }
    return imaging || Promise.resolve();
  }

  /* ---- disk space: slow, so only when asked for ---- */
  let disk = null, sizing = null;
  function diskNow() {
    if (!sizing) sizing = request('/system/df', 'GET', 120e3).then((d) => { disk = { at: Date.now(), rows: tellDisk(d) }; return disk; }).finally(() => { sizing = null; });
    return sizing;
  }

  /* ---- activity: Docker's own event stream, kept in /config so a restart doesn't lose it ---- */
  const file = path.join(configDir, 'docker-activity.json');
  let log = [], conn = null, retryAt = 0, saving = null, activityError = '';
  try { const l = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(l)) log = l.filter((e) => e && typeof e.name === 'string' && Number.isFinite(e.t)).slice(-KEEP); } catch { /* none yet */ }
  function note(e) {
    const name = e.Actor && e.Actor.Attributes && e.Actor.Attributes.name;
    const act = String(e.Action || e.status || '');
    const what = /^health_status/.test(act) ? (/unhealthy/.test(act) ? 'unhealthy' : '') : act;
    if (!name || !['create', 'start', 'die', 'oom', 'destroy', 'unhealthy'].includes(what)) return;
    const t = e.timeNano ? Math.round(e.timeNano / 1e6) : e.time * 1000;
    if (log.some((x) => x.t === t && x.name === name && x.what === what)) return; // seen before reconnecting
    log.push({ t, name: String(name).slice(0, 100), what, ...(what === 'die' ? { code: Number(e.Actor.Attributes.exitCode) || 0 } : {}) });
    log = log.slice(-KEEP);
    if (!saving) { saving = setTimeout(() => { saving = null; fsp.writeFile(file, JSON.stringify(log), { mode: 0o600 }).catch(() => {}); }, 3000); saving.unref(); }
  }
  function listen() {
    const filters = JSON.stringify({ type: ['container'], event: ['create', 'start', 'die', 'oom', 'destroy', 'health_status'] });
    const since = log.length ? Math.floor(log[log.length - 1].t / 1000) : Math.floor(Date.now() / 1000) - 24 * 3600;
    const lost = (why) => { if (conn === req) { conn = null; retryAt = Date.now() + 30e3; if (why) activityError = why; } };
    const req = http.request(options(`/events?since=${since}&filters=${enc(filters)}`), (res) => {
      if (res.statusCode !== 200) { res.resume(); return lost(res.statusCode === 403 ? 'Docker refused it. A socket proxy needs EVENTS=1.' : `Docker answered ${res.statusCode}.`); }
      activityError = '';
      let rest = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { const lines = (rest + d).split('\n'); rest = lines.pop().slice(0, 65536); for (const l of lines) if (l.trim()) { try { note(JSON.parse(l)); } catch { /* not an event */ } } });
      res.on('end', () => lost()); res.on('error', () => lost());
    });
    req.on('error', () => lost('Docker could not be reached.'));
    req.end();
    conn = req;
  }
  function tick() {
    if (activityOn() && !conn && Date.now() >= retryAt) listen();
    else if (!activityOn() && conn) { const c = conn; conn = null; c.destroy(); }
  }
  setTimeout(tick, 500).unref();
  setInterval(tick, 5000).unref();

  /* ---- one app ---- */
  async function details(id) {
    const j = await request(`/containers/${enc(id)}/json`);
    await refreshImages();
    const hc = j.HostConfig || {}, ns = j.NetworkSettings || {}, x = summary(j);
    const ports = [];
    for (const [inside, maps] of Object.entries(ns.Ports || {})) {
      if (!maps || !maps.length) ports.push({ inside, outside: '' });
      else for (const o of new Set(maps.map((m) => m.HostPort))) ports.push({ inside, outside: o });
    }
    return {
      image: (j.Config && j.Config.Image) || '', imageCreated: images.get(j.Image) || null, created: Date.parse(j.Created) || null,
      started: j.State && j.State.Running ? Date.parse(x.started) || null : null, finished: j.State && !j.State.Running ? Math.max(0, Date.parse(x.finished)) || null : null,
      restarts: x.restarts, exitCode: x.exitCode, oom: x.oom, restartPolicy: (hc.RestartPolicy && hc.RestartPolicy.Name) || 'no', memoryLimit: hc.Memory || 0, privileged: !!hc.Privileged,
      networks: Object.entries(ns.Networks || {}).map(([name, n]) => ({ name, ip: (n && n.IPAddress) || '' })), ports,
      folders: (j.Mounts || []).map((m) => ({ from: m.Type === 'volume' ? `volume ${m.Name}` : m.Source || '', to: m.Destination || '', readOnly: m.RW === false })),
    };
  }
  function logTail(id, lines) {
    return new Promise((resolve, reject) => {
      const req = http.request(options(`/containers/${enc(id)}/logs?stdout=1&stderr=1&tail=${lines}`), (res) => {
        const chunks = []; let size = 0;
        res.on('data', (c) => { size += c.length; chunks.push(c); if (size > 1024 * 1024) req.destroy(new Error('The log lines are too long to show')); });
        res.on('end', () => (res.statusCode === 200 ? resolve(plainLog(Buffer.concat(chunks))) : reject(new Error(`Docker answered ${res.statusCode}`))));
      });
      req.on('error', reject);
      req.setTimeout(10e3, () => req.destroy(new Error('Docker took too long')));
      req.end();
    });
  }

  return {
    refreshUsage, usageOf, refreshProblems, problems, refreshImages, imageCreated: (id) => images.get(id) || null,
    diskNow, disk: () => disk, activity: () => ({ items: tellActivity(log).slice(0, 100), error: activityError }), details, logTail,
  };
};
Object.assign(module.exports, { reading, between, problemOf, tellActivity, tellDisk, plainLog });
