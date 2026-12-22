'use strict';
/*
 * What Docker knows beyond the tiles: the extra lines on a tile, the "needs attention" line, and the Docker window
 * (busiest apps, recent activity, disk space, one app's details). Home network only; each part has its own option.
 * Uses el / api / $ / state / fmtBytes from app.js and h() from theme-ui.js.
 */

const fmtRate = (n) => (n < 999500 ? `${Math.round(n / 1000)} KB/s` : `${fmtBytes(n)}/s`);
const fmtCpu = (n) => `${n >= 10 ? Math.round(n) : n}%`;
function fmtAgo(t) {
  const m = Math.max(0, Math.round((Date.now() - t) / 60e3));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) { const x = Math.round(m / 60); return `${x} hour${x === 1 ? '' : 's'} ago`; }
  const d = Math.round(m / 1440);
  if (d < 60) return `${d} days ago`;
  return d < 700 ? `${Math.round(d / 30.4)} months ago` : `${(d / 365).toFixed(1)} years ago`;
}
// "v4.0.9", or how old the image is when it doesn't say.
const versionText = (i) => (i.version ? (/^\d/.test(i.version) ? `v${i.version}` : i.version) : i.imageCreated ? `image ${fmtAgo(i.imageCreated)}` : '');

// The chosen extras for a tile, as short lines: load, network, then what doesn't change.
function tileFacts(i, look) {
  if (i.kind !== 'app' || state.data.remote) return [];
  const live = [], net = [], fixed = [];
  const u = i.usage;
  if (u && look.usage) { if (u.cpu !== null) live.push(fmtCpu(u.cpu)); live.push(fmtBytes(u.mem)); }
  if (u && look.net && u.rx !== null) net.push(`↓ ${fmtRate(u.rx)} ↑ ${fmtRate(u.tx)}`);
  if (look.ports && i.ports && i.ports.length) fixed.push(i.ports.slice(0, 3).map((p) => `:${p}`).join(' ') + (i.ports.length > 3 ? ' …' : ''));
  if (look.version && versionText(i)) fixed.push(versionText(i));
  return [live, net, fixed].filter((l) => l.length).map((l) => { const e = el('span', 'facts', l.join(' · ')); e.title = l.join(' · '); return e; });
}

/* ------------------------------------------------------------ needs attention */

// Ignored problems are remembered in this browser. The key changes when it happens again, so it comes back then.
const ignored = {
  all() { try { const l = JSON.parse(localStorage.getItem('uh-ignored') || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } },
  add(k) { try { localStorage.setItem('uh-ignored', JSON.stringify([...new Set([...this.all(), k])].slice(-100))); } catch { /* private mode */ } },
};
const openProblems = (list) => { const skip = ignored.all(); return (list || []).filter((p) => !skip.includes(p.key)); };

function renderAttention(d) {
  const box = $('#attention');
  const list = !d.docker || state.edit || state.query.trim() || state.settings || state.visitors || state.proxies ? [] : openProblems(d.docker.attention);
  box.hidden = !list.length;
  if (!list.length) { box.replaceChildren(); return; }
  const text = list.length === 1 ? `${list[0].name} ${list[0].text}` : `${list.length} apps need attention: ${list.map((p) => p.name).slice(0, 4).join(', ')}${list.length > 4 ? ' …' : ''}`;
  const b = el('button', `attn${list.some((p) => p.level === 'bad') ? ' bad' : ''}`, text);
  b.type = 'button'; b.title = 'Show what is wrong';
  b.addEventListener('click', () => dockerOpen());
  box.replaceChildren(b);
}

/* ------------------------------------------------------------ the window */

const dk = { data: null, sort: 'cpu', all: false, moreActivity: false, app: null, timer: 0, busy: false, diskBusy: false, diskError: '' };
const dockerHasWindow = (d) => !!(d && d.docker && (d.docker.top || d.docker.activity || d.docker.disk || d.docker.details || d.docker.attention));
const appName = (id) => ((state.data.apps || []).find((a) => a.id === id) || {}).name || id;

function dockerOpen(id) {
  const dlg = $('#docker-dialog');
  dk.app = null; dk.all = false; dk.moreActivity = false; dk.diskError = '';
  if (!dlg.open) dlg.showModal();
  dockerRender();
  if (id) dockerApp(id);
  dockerLoad();
  clearInterval(dk.timer);
  dk.timer = setInterval(() => { if (!document.hidden && !dk.app) dockerLoad(); }, 5000);
}

async function dockerLoad() {
  if (dk.busy) return;
  dk.busy = true;
  try { dk.data = await api('GET', 'api/docker/overview'); dk.error = ''; } catch (e) { dk.error = e.message; } finally { dk.busy = false; }
  if ($('#docker-dialog').open && !dk.app) dockerRender();
}

function linkTo(id) {
  if (!state.data.docker.details || !(state.data.apps || []).some((a) => a.id === id)) return h('span', { class: 'dk-name' }, appName(id));
  return h('button', { type: 'button', class: 'dk-name dk-link', title: 'Details', 'data-app': id, onclick: () => dockerApp(id) }, appName(id));
}

const section = (title, ...kids) => h('section', { class: 'dk-sec' }, h('h3', {}, title), ...kids);

function usageSection(x) {
  const rows = x.usage.filter((u) => u.mem !== null).sort((a, b) => (b[dk.sort] || 0) - (a[dk.sort] || 0) || b.mem - a.mem);
  if (!rows.length) return section('Using the most', h('p', { class: 'hint' }, 'Docker gave no figures. With a socket proxy, check that CONTAINERS=1.'));
  const most = Math.max(1, ...rows.map((u) => (dk.sort === 'cpu' ? u.cpu || 0 : u.mem)));
  const tab = (k, t) => h('button', { type: 'button', 'aria-pressed': String(dk.sort === k), onclick: () => { dk.sort = k; dockerRender(); } }, t);
  const show = dk.all ? rows : rows.slice(0, 5);
  return section('Using the most',
    h('div', { class: 'tp-seg dk-sort', role: 'group', 'aria-label': 'Order by' }, tab('cpu', 'CPU'), tab('mem', 'Memory')),
    h('ul', { class: 'dk-list' }, show.map((u) => h('li', { style: `--p:${Math.round((dk.sort === 'cpu' ? u.cpu || 0 : u.mem) / most * 100)}%` },
      linkTo(u.id), h('span', { class: 'dk-num', title: 'CPU, as a share of the whole server' }, u.cpu === null ? '…' : fmtCpu(u.cpu)), h('span', { class: 'dk-num' }, fmtBytes(u.mem)),
      h('span', { class: 'dk-net' }, u.rx === null ? '' : `↓ ${fmtRate(u.rx)}  ↑ ${fmtRate(u.tx)}`)))),
    rows.length > 5 ? h('button', { type: 'button', class: 'dk-more', onclick: () => { dk.all = !dk.all; dockerRender(); } }, dk.all ? 'Show fewer' : `Show all ${rows.length}`) : null);
}

function diskSection(x) {
  const run = async () => {
    dk.diskBusy = true; dk.diskError = ''; dockerRender();
    try { dk.data.disk = await api('GET', 'api/docker/disk'); } catch (e) { dk.diskError = e.message; } finally { dk.diskBusy = false; dockerRender(); }
  };
  const btn = h('button', { type: 'button', class: 'btn small', disabled: dk.diskBusy, onclick: run }, dk.diskBusy ? 'Working it out…' : x.disk ? 'Check again' : 'Work it out');
  const total = x.disk ? x.disk.rows.reduce((n, r) => n + r.size, 0) : 0;
  return section('Disk space',
    x.disk ? h('ul', { class: 'dk-list' }, x.disk.rows.filter((r) => r.size).map((r) => h('li', { style: `--p:${Math.round(r.size / Math.max(1, total) * 100)}%` }, h('span', { class: 'dk-name' }, r.label), h('span', { class: 'dk-num wide' }, fmtBytes(r.size)), h('span', { class: 'dk-net' }, r.unused ? `${fmtBytes(r.unused)} not in use` : '')))) : null,
    dk.diskError ? h('p', { class: 'error' }, dk.diskError) : null,
    h('div', { class: 'dk-foot' }, btn, h('span', { class: 'hint' }, x.disk ? `${fmtBytes(total)} in all, checked ${fmtAgo(x.disk.at)}` : 'Can take a minute on a big server.')));
}

function activitySection(x) {
  const a = x.activity, items = dk.moreActivity ? a.items : a.items.slice(0, 5);
  return section('Recent activity',
    items.length ? h('ul', { class: 'dk-list plain' }, items.map((e) => h('li', {}, linkTo(e.name), h('span', { class: `dk-what ${e.level}` }, e.text), h('time', { datetime: new Date(e.t).toISOString(), title: new Date(e.t).toLocaleString() }, fmtAgo(e.t)))))
      : h('p', { class: 'hint' }, a.error || 'Nothing has started, stopped or changed lately.'),
    a.items.length > 5 ? h('button', { type: 'button', class: 'dk-more', onclick: () => { dk.moreActivity = !dk.moreActivity; dockerRender(); } }, dk.moreActivity ? 'Show less' : 'Show more') : null);
}

function dockerRender() {
  const body = $('#docker-body');
  const on = state.data.docker || {};
  // Keep the keyboard where it was when the figures refresh.
  const at = document.activeElement && body.contains(document.activeElement) ? [...body.querySelectorAll('button')].indexOf(document.activeElement) : -1;
  $('#docker-title').textContent = 'Containers';
  $('#docker-back').hidden = true;
  const x = dk.data, parts = [];
  if (!x) { body.replaceChildren(h('p', { class: 'hint' }, dk.error || 'Asking Docker…')); return; }
  const bad = openProblems(x.attention);
  if (bad.length) {
    parts.push(section('Needs attention', h('ul', { class: 'dk-list plain' }, bad.map((p) => h('li', {}, linkTo(p.id), h('span', { class: `dk-what ${p.level}` }, p.text),
      h('button', { type: 'button', class: 'dk-more', title: 'Hide this in this browser until it happens again', onclick: () => { ignored.add(p.key); dockerRender(); renderAttention(state.data); } }, 'Ignore'))))));
  }
  if (x.usage) parts.push(usageSection(x));
  else if (on.details) parts.push(section('Apps', h('div', { class: 'dk-apps' }, state.data.apps.map((a) => linkTo(a.id)))));
  if (x.activity) parts.push(activitySection(x));
  if (on.disk) parts.push(diskSection(x));
  parts.push(h('p', { class: 'hint' }, 'Choose what this shows under Settings → Docker details.'));
  body.replaceChildren(...parts);
  if (at >= 0) { const b = body.querySelectorAll('button')[at]; if (b) b.focus(); }
}

async function dockerApp(id) {
  dk.app = id;
  const body = $('#docker-body'), item = state.data.apps.find((a) => a.id === id) || { id };
  $('#docker-title').textContent = appName(id);
  $('#docker-back').hidden = false;
  body.replaceChildren(h('p', { class: 'hint' }, 'Asking Docker…'));
  let x;
  try { x = await api('GET', `api/docker/app/${encodeURIComponent(id)}`); } catch (e) { if (dk.app === id) body.replaceChildren(h('p', { class: 'error' }, e.message)); return; }
  if (dk.app !== id) return; // gone back meanwhile
  const when = (t) => h('span', { title: new Date(t).toLocaleString() }, fmtAgo(t));
  const rows = [
    ['State', statusWords(item, 'uptime')],
    x.finished && x.state !== 'running' && x.exitCode ? ['Ended with', x.oom ? 'Out of memory' : `Code ${x.exitCode}`] : null,
    ['Restarts by itself', x.restarts ? `${x.restarts}` : 'None'],
    ['Image', x.image], x.version ? ['Version', x.version] : null, x.imageCreated ? ['Image made', when(x.imageCreated)] : null,
    x.created ? ['Container made', when(x.created)] : null,
    ['Network', x.networks.map((n) => (n.ip ? `${n.name} (${n.ip})` : n.name)).join(', ') || 'None'],
    ['Ports', x.ports.length ? h('div', {}, x.ports.map((p) => h('div', {}, p.outside ? `${p.outside} → ${p.inside}` : `${p.inside} (not published)`))) : 'None'],
    ['Folders', x.folders.length ? h('div', {}, x.folders.map((f) => h('div', {}, `${f.from} → ${f.to}${f.readOnly ? ' (read-only)' : ''}`))) : 'None'],
    x.memoryLimit ? ['Memory limit', fmtBytes(x.memoryLimit)] : null,
    x.privileged ? ['Privileged', 'Yes: full access to the server'] : null,
  ].filter(Boolean);
  const parts = [h('dl', { class: 'dk-dl' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))];
  if (x.logs) {
    const out = h('pre', { class: 'dk-log', tabindex: 0, 'aria-label': 'Log', hidden: true });
    const go = h('button', { type: 'button', class: 'btn small', onclick: async () => {
      go.disabled = true;
      try { const r = await api('GET', `api/docker/logs/${encodeURIComponent(id)}`); out.textContent = r.log.trim() || 'The log is empty.'; } catch (e) { out.textContent = e.message; }
      out.hidden = false; out.scrollTop = out.scrollHeight; go.disabled = false; go.textContent = 'Refresh the log';
    } }, 'Show the last 100 log lines');
    parts.push(h('div', { class: 'dk-foot' }, go), out);
  }
  body.replaceChildren(...parts);
}

$('#docker-back').addEventListener('click', () => { dk.app = null; dockerRender(); dockerLoad(); });
$('#docker-dialog').addEventListener('close', () => { clearInterval(dk.timer); dk.app = null; });
