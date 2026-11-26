'use strict';
/*
 * Edit-mode "Visitors" panel: the history kept in /config/analytics, as stat tiles, two charts over time
 * and a few tables. Uses el / api / toast from app.js. Charts are plain inline SVG — no chart library.
 */

const vizState = { data: null, loading: false, error: '', days: 30, table: false, loadedFor: 0 };

// Short, plain names for the chips in the recent list.
const RECENT_LABELS = {
  login_fail: 'wrong password', lockout: 'locked out', blocked_geo: 'country',
  blocked_host: 'host name', blocked_rate: 'too many requests', blocked_origin: 'cross-site',
  blocked_edit: 'edit from outside',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};
// Series colours live in CSS (light and dark steps), so a chart reads correctly in both.
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
const niceNum = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : String(n));
const shortDay = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/* ---- connection status for Nginx Proxy Manager and Cloudflare ---- */

const connState = { data: null, loading: false, error: '' };

async function connLoad(fresh) {
  if (connState.loading) return;
  connState.loading = true;
  try { connState.data = await api('GET', `api/connections${fresh ? '?fresh=1' : ''}`); connState.error = ''; }
  catch (e) { connState.error = e.message; }
  connState.loading = false;
  render();
}

// A chip plus a line of detail for one service. `which` is 'npm' or 'cloudflare'.
function connLine(which, label) {
  const row = el('div', 'sec-line');
  const c = connState.data && connState.data[which];
  if (!connState.data) {
    connLoad();
    row.append(el('span', 'sec-chip', 'checking…'), `${label}: contacting it now.`);
    return row;
  }
  if (connState.error) { row.append(el('span', 'sec-chip bad', 'unknown'), `${label}: ${connState.error}`); return row; }
  if (!c || !c.configured) { row.append(el('span', 'sec-chip', 'not set up'), `${label} is not configured on this container.`); return row; }
  if (!c.ok) {
    row.append(el('span', 'sec-chip bad', 'not connected'), `${label}: ${c.error}`);
    return row;
  }
  const warn = which === 'cloudflare' && c.status && c.status !== 'healthy';
  row.append(el('span', `sec-chip ${warn ? 'bad' : 'on'}`, warn ? c.status : 'connected'), `${label}: ${c.detail}${c.ms ? ` (${c.ms} ms)` : ''}`);
  return row;
}

function connectionsBox(d) {
  const hasNpm = d.npm && d.npm.configured;
  const hasCf = d.cloudflare && d.cloudflare.configured;
  if (!hasNpm && !hasCf) return document.createDocumentFragment();
  const box = el('section', 'remote-box');
  box.append(el('h3', 'npm-title', 'Connections'));
  if (hasNpm) box.append(connLine('npm', 'Nginx Proxy Manager'));
  if (hasCf) box.append(connLine('cloudflare', 'Cloudflare'));
  const b = el('div', 'sec-btns');
  const again = el('button', 'btn', 'Check again'); again.type = 'button';
  again.addEventListener('click', () => { connState.data = null; render(); connLoad(true); });
  b.append(again);
  if (connState.data && connState.data.checkedAt) b.append(el('span', 'hint', `Checked ${new Date(connState.data.checkedAt).toLocaleTimeString()}`));
  box.append(b);
  return box;
}

async function vizLoad(force) {
  if (vizState.loading) return;
  if (!force && vizState.data && vizState.loadedFor === vizState.days) return;
  vizState.loading = true;
  try {
    vizState.data = await api('GET', `api/analytics?days=${vizState.days}`);
    vizState.loadedFor = vizState.days;
    vizState.error = '';
  } catch (e) { vizState.error = e.message; }
  vizState.loading = false;
  render();
}

/*
 * One stacked bar chart. `series` is [{ key, label, color }]; rows are the per-day objects.
 * Bars sit on the baseline, the top segment has rounded ends, and segments are separated by a 2px gap.
 */
function barChart(rows, series, opts = {}) {
  const W = 760; const H = 170; const padL = 34; const padR = 8; const padT = 10; const padB = 20;
  const wrap = el('div', 'viz-chart');
  const plotW = W - padL - padR; const plotH = H - padT - padB;
  const max = Math.max(1, ...rows.map((r) => series.reduce((a, s) => a + (r[s.key] || 0), 0)));
  const step = plotW / Math.max(1, rows.length);
  const barW = Math.max(2, Math.min(26, step - (rows.length > 60 ? 1 : 2)));
  const y = (v) => padT + plotH - (v / max) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'viz-svg', role: 'img', 'aria-label': opts.label || 'chart' });

  // Recessive grid: a baseline and one midline, labelled. Not a line per value.
  for (const v of [0, max / 2, max]) {
    const yy = y(v);
    svg.append(svgEl('line', { x1: padL, x2: W - padR, y1: yy, y2: yy, class: v === 0 ? 'viz-axis' : 'viz-grid' }));
    const t = svgEl('text', { x: padL - 6, y: yy + 3.5, class: 'viz-tick', 'text-anchor': 'end' });
    t.textContent = niceNum(Math.round(v));
    svg.append(t);
  }

  rows.forEach((r, i) => {
    const x = padL + i * step + (step - barW) / 2;
    let acc = 0;
    const stack = series.map((s) => ({ s, v: r[s.key] || 0 })).filter((p) => p.v > 0);
    stack.forEach((p, idx) => {
      const top = idx === stack.length - 1;
      const y1 = y(acc + p.v); const y0 = y(acc);
      let h = Math.max(1, y0 - y1 - (idx > 0 ? 2 : 0)); // 2px gap above the segment below
      const yy = y0 - h;
      acc += p.v;
      if (top) {
        const rr = Math.min(4, barW / 2, h);
        svg.append(svgEl('path', {
          d: `M${x} ${yy + h} L${x} ${yy + rr} Q${x} ${yy} ${x + rr} ${yy} L${x + barW - rr} ${yy} Q${x + barW} ${yy} ${x + barW} ${yy + rr} L${x + barW} ${yy + h} Z`,
          fill: p.s.color,
        }));
      } else {
        svg.append(svgEl('rect', { x, y: yy, width: barW, height: h, fill: p.s.color }));
      }
    });
    // Full-height hit area, wider than the bar, so hovering anywhere in the day's column works.
    const hit = svgEl('rect', { x: padL + i * step, y: padT, width: step, height: plotH, fill: 'transparent', class: 'viz-hit' });
    hit.addEventListener('mouseenter', () => {
      const parts = series.map((s) => `${s.label}: ${r[s.key] || 0}`).join(' · ');
      tip.textContent = `${r.day} — ${parts}`;
      tip.hidden = false;
      tip.style.left = `${Math.min(80, Math.max(0, (i / Math.max(1, rows.length - 1)) * 100))}%`;
    });
    hit.addEventListener('mouseleave', () => { tip.hidden = true; });
    svg.append(hit);
  });

  // X labels: first, middle and last day only, so they never collide.
  for (const i of [...new Set([0, Math.floor(rows.length / 2), rows.length - 1])]) {
    if (!rows[i]) continue; // eslint-disable-line no-continue
    const t = svgEl('text', {
      x: Math.min(W - padR, Math.max(padL, padL + i * step + step / 2)), y: H - 6,
      class: 'viz-tick', 'text-anchor': i === 0 ? 'start' : i === rows.length - 1 ? 'end' : 'middle',
    });
    t.textContent = shortDay(rows[i].day);
    t.setAttribute('x', i === 0 ? padL : i === rows.length - 1 ? W - padR : padL + i * step + step / 2);
    svg.append(t);
  }

  const head = el('div', 'viz-chart-head');
  head.append(el('h5', null, opts.title || ''));
  const legend = el('div', 'viz-legend');
  for (const s of series) {
    const item = el('span', 'viz-key');
    const dot = el('span', 'viz-dot'); dot.style.background = s.color;
    item.append(dot, s.label);
    legend.append(item);
  }
  head.append(legend);

  const plot = el('div', 'viz-plot');
  const tip = el('div', 'viz-tip'); tip.hidden = true;
  plot.append(svg, tip);
  wrap.append(head, plot);
  return wrap;
}

function vizTile(label, value, note) {
  const t = el('div', 'viz-tile');
  t.append(el('div', 'viz-num', String(value)), el('div', 'viz-label', label));
  if (note) t.append(el('div', 'viz-note', note));
  return t;
}

// nameEl: optional (name) -> Node, to show the name as something other than plain text (addresses).
function vizTable(title, rows, unit, nameEl) {
  const box = el('div', 'viz-col');
  if (title) box.append(el('h5', null, title));
  if (!rows.length) { box.append(el('p', 'hint', 'Nothing yet.')); return box; }
  const max = rows[0].count || 1;
  const list = el('div', 'viz-bars');
  for (const r of rows) {
    const row = el('div', 'viz-bar-row');
    const name = el('span', 'viz-bar-name');
    if (nameEl) name.append(nameEl(r.name)); else name.textContent = r.name;
    const track = el('span', 'viz-bar-track');
    const fill = el('span', 'viz-bar-fill');
    fill.style.width = `${Math.max(3, (r.count / max) * 100)}%`;
    track.append(fill);
    row.append(name, track, el('span', 'viz-bar-num', `${r.count}${unit || ''}`));
    list.append(row);
  }
  box.append(list);
  return box;
}

function visitorsBox(d) {
  const a = d.analytics;
  if (!a || d.remote) return document.createDocumentFragment();
  const box = el('section', 'remote-box viz-box');
  box.append(el('h3', 'npm-title', 'Visitors'));
  if (!a.enabled) {
    box.append(el('p', 'hint', 'Visitor history is turned off (ANALYTICS=false). Turn it on to record visits, sign-ins and blocked requests in /config/analytics.'));
    return box;
  }

  box.append(el('p', 'hint', `Every page load, sign-in and blocked request is written to /config/analytics — a plain text file per day plus one small rolled-up file, no database needed. Full events are kept ${a.rawDays} days, the daily totals ${a.keepDays}. Addresses: ${a.ipMode === 'none' ? 'not recorded' : a.ipMode === 'masked' ? 'partly hidden' : 'recorded in full'} (ANALYTICS_IP_MODE).`));

  // Filters in one row above the charts.
  const bar = el('div', 'viz-controls');
  for (const n of [7, 30, 90, 365]) {
    const b = el('button', `btn viz-range${vizState.days === n ? ' on' : ''}`, n === 365 ? '1 year' : `${n} days`);
    b.type = 'button';
    b.addEventListener('click', () => { vizState.days = n; vizLoad(true); });
    bar.append(b);
  }
  const dl = el('a', 'btn', 'Download CSV');
  dl.href = `api/analytics/export?days=${vizState.days}`;
  bar.append(dl);
  const tog = el('button', 'btn', vizState.table ? 'Hide numbers' : 'Show numbers'); tog.type = 'button';
  tog.addEventListener('click', () => { vizState.table = !vizState.table; render(); });
  bar.append(tog);
  box.append(bar);

  if (vizState.error) { box.append(el('p', 'npm-error', vizState.error)); return box; }
  if (!vizState.data || vizState.loadedFor !== vizState.days) { vizLoad(); box.append(el('p', 'hint', 'Loading…')); return box; }

  const v = vizState.data;
  const t = v.totals;
  const methodNote = Object.entries(v.methods || {}).map(([k, n]) => `${n} ${k}`).join(', ');
  const tiles = el('div', 'viz-tiles');
  tiles.append(
    vizTile('Page loads', t.visits, `${t.lan} on your network, ${t.remote} from outside`),
    vizTile('Visitors a day', Math.round(t.uniq / Math.max(1, v.days) * 10) / 10, 'average distinct addresses'),
    vizTile('Apps opened', t.opened || 0, 'tiles clicked'),
    vizTile('Sign-ins', t.loginOk, methodNote ? `by ${methodNote}` : `${t.loginFail} failed, ${t.lockout} lockout${t.lockout === 1 ? '' : 's'}`),
    vizTile('Blocked', t.blocked, 'country, host, rate and cross-site'),
    vizTile('Scans', t.probes || 0, 'requests for paths that do not exist'),
  );
  box.append(tiles);

  const lan = cssVar('--c-lan'); const remote = cssVar('--c-remote');
  const fail = cssVar('--c-fail'); const blocked = cssVar('--c-blocked');
  box.append(barChart(v.series, [
    { key: 'lan', label: 'Home network', color: lan },
    { key: 'remote', label: 'From outside', color: remote },
  ], { title: 'Page loads a day', label: 'Page loads a day, home network and outside' }));
  box.append(barChart(v.series, [
    { key: 'loginFail', label: 'Failed sign-ins', color: fail },
    { key: 'blocked', label: 'Blocked requests', color: blocked },
  ], { title: 'Failed sign-ins and blocked requests a day', label: 'Failed sign-ins and blocked requests a day' }));

  const cols = el('div', 'viz-cols');
  cols.append(
    vizTable('Most opened apps', v.opens),
    vizTable('Countries', v.countries),
    vizTable(v.ipMode === 'none' ? 'Addresses (not recorded)' : 'Busiest addresses', v.ips, '', ipLink),
    vizTable('Browsers', v.agents),
  );
  box.append(cols);

  // What scanners asked for. Paths are shown as plain text, never as links.
  if (v.paths && v.paths.length) {
    const scans = el('div', 'viz-col viz-wide');
    scans.append(el('h5', null, 'Most probed paths'));
    scans.append(el('p', 'hint', 'Requests for paths this app does not have — almost always bots looking for a way in. Nothing here reached anything; they are listed so you can see what is being tried.'));
    scans.append(vizTable('', v.paths).lastChild);
    box.append(scans);
  }

  if (v.apps && v.apps.length) {
    const av = el('div', 'viz-col viz-wide');
    av.append(el('h5', null, 'App availability'));
    av.append(el('p', 'hint', `From the Remote URL check that runs every ${d.monitor && d.monitor.minutes ? d.monitor.minutes : 5} minutes, so it measures the whole path (Cloudflare, tunnel, proxy, app) as seen from this container.`));
    const tbl = el('table', 'viz-data');
    const head = el('tr');
    for (const h of ['App', 'Up', 'Checks', 'Missed', 'Outages']) head.append(el('th', null, h));
    tbl.append(head);
    for (const a2 of v.apps) {
      const tr = el('tr');
      tr.append(el('td', null, a2.name || a2.id));
      const up = el('td', null, `${a2.up}%`);
      if (a2.up < 99) up.className = 'viz-down';
      tr.append(up, el('td', null, String(a2.checks)), el('td', null, String(a2.down)), el('td', null, String(a2.outages)));
      tbl.append(tr);
    }
    av.append(tbl);
    box.append(av);
  }

  if (vizState.table) {
    const tbl = el('table', 'viz-data');
    const head = el('tr');
    for (const h of ['Day', 'Page loads', 'Visitors', 'Home', 'Outside', 'Opened', 'Sign-ins', 'Failed', 'Lockouts', 'Blocked', 'Scans']) head.append(el('th', null, h));
    tbl.append(head);
    for (const r of [...v.series].reverse()) {
      const tr = el('tr');
      for (const c of [r.day, r.visits, r.uniq, r.lan, r.remote, r.opened || 0, r.loginOk, r.loginFail, r.lockout, r.blocked, r.probes || 0]) tr.append(el('td', null, String(c)));
      tbl.append(tr);
    }
    box.append(tbl);
  }

  if (v.recent && v.recent.length) {
    box.append(el('h5', null, 'Recent failed sign-ins and blocked requests'));
    const list = el('div', 'viz-recent');
    for (const e of v.recent.slice(0, 25)) {
      const row = el('div', 'sec-line');
      const kind = RECENT_LABELS[e.kind] || e.kind.replace(/_/g, ' ');
      row.append(el('span', 'sec-chip', kind));
      row.append(`${new Date(e.t).toLocaleString()} · `, e.ip ? ipLink(e.ip) : 'address not recorded', `${e.country && e.country !== 'XX' ? ` (${e.country})` : ''}${e.detail ? ` · ${e.detail}` : ''}`);
      list.append(row);
    }
    box.append(list);
  }
  return box;
}
