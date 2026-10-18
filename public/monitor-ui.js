'use strict';
/* Edit-mode "Monitoring" panel: remote-address checks and update badges. Uses el / api / toast / load from app.js. */

function monitorBox(d) {
  const m = d.monitor;
  if (!m) return document.createDocumentFragment();
  const box = el('section', 'remote-box');
  box.append(el('h3', 'npm-title', 'Monitoring'));
  if (!m.uptime) {
    box.append(el('p', 'hint', 'Remote address checks are turned off (UPTIME_CHECKS=false).'));
  } else {
    const bad = m.items.filter((x) => x.s !== 'up');
    box.append(el('p', 'hint', `Every ${m.minutes} minutes the server visits each tile's Remote URL, so a small dot on the tile shows whether the whole path (Cloudflare, tunnel, Nginx Proxy Manager, app) works. ${m.items.length} checked: ${m.items.length - bad.length} answering${bad.length ? `, ${bad.length} not` : ''}.`));
    for (const x of bad) {
      const row = el('div', 'sec-line');
      row.append(el('span', `sec-chip${x.s === 'warn' ? '' : ''}`, x.s === 'warn' ? '404' : 'down'), `${x.name} — ${x.url}${x.code ? ` (HTTP ${x.code})` : x.error ? ` (${x.error})` : ''}`);
      box.append(row);
    }
    const b = el('div', 'sec-btns');
    const go = el('button', 'btn', 'Check now'); go.type = 'button';
    go.addEventListener('click', async () => {
      go.disabled = true; go.textContent = 'Checking…';
      try { await api('POST', 'api/uptime/check'); await load(); toast('Checked'); } catch (e) { toast(e.message); }
    });
    b.append(go); box.append(b);
  }
  box.append(el('p', 'hint', m.updatesFile
    ? 'Update badges (↑) come from Unraid\'s own update check.'
    : 'Update badges (↑) are off: map /var/lib/docker/unraid-update-status.json into this container as /unraid-update-status.json (read-only) to turn them on.'));
  return box;
}
