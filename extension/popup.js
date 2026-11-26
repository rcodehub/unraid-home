'use strict';
/* global api, getSettings, cleanUrl */
const $ = (s) => document.querySelector(s);

function ago(iso) {
  if (!iso) return '';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleString();
}

async function show(status) {
  const s = await getSettings();
  const st = status || (await api.storage.local.get('status')).status;
  const box = $('#status');
  box.className = `status ${st ? st.kind : 'setup'}`;
  if (!cleanUrl(s.url)) {
    $('#message').textContent = 'Set your homepage\'s address in Settings to start.';
    $('#when').textContent = '';
  } else if (!st) {
    $('#message').textContent = 'Not synced yet.';
    $('#when').textContent = '';
  } else {
    $('#message').textContent = st.message;
    const parts = [`Checked ${ago(st.at)}`];
    if (!st.ok && st.lastOk) parts.push(`last synced ${ago(st.lastOk)}`);
    $('#when').textContent = `${parts.join(' · ')} · folder "${s.folder || 'Server'}"`;
  }
  $('#home').hidden = !cleanUrl(s.url);
}

$('#sync').addEventListener('click', async () => {
  const b = $('#sync');
  b.disabled = true; b.textContent = 'Syncing…';
  try { await show(await api.runtime.sendMessage({ type: 'sync' })); } finally { b.disabled = false; b.textContent = 'Sync now'; }
});
$('#settings').addEventListener('click', () => { api.runtime.openOptionsPage(); window.close(); });
$('#home').addEventListener('click', async () => { const s = await getSettings(); api.tabs.create({ url: `${cleanUrl(s.url)}/` }); window.close(); });
show();
