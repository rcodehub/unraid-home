'use strict';
/* global api, DEFAULTS, getSettings, cleanUrl, originPattern */
const $ = (s) => document.querySelector(s);
let keeping = false; // the saved choice for "Keep the order and folders"

async function fill() {
  const s = await getSettings();
  $('#url').value = s.url;
  $('#folder').value = s.folder;
  $('#place').value = s.place;
  $('#which').value = s.which;
  $('#groups').checked = !!s.groups;
  $('#hidden').checked = !!s.hidden;
  $('#keepOrder').checked = !!s.keepOrder;
  $('#minutes').value = s.minutes;
  // Turning your own arrangement off removes what you added, so say so before it's saved.
  const warn = () => { $('#keep-off').hidden = !keeping || $('#keepOrder').checked; };
  keeping = !!s.keepOrder;
  $('#keepOrder').addEventListener('change', warn);
  const { status } = await api.storage.local.get('status');
  if (status) showStatus(status);
}

function showStatus(st) {
  const box = $('#status');
  box.hidden = false;
  box.className = `status ${st.kind}`;
  $('#message').textContent = st.message;
}

function note(text, cls) { const n = $('#note'); n.textContent = text; n.className = cls || ''; }

/*
 * Saving asks the browser for permission to read from the homepage. Browsers only show that prompt from
 * inside a click or key press, and Firefox is strict about it, so the request is made first, before
 * anything is awaited.
 */
async function save() {
  const url = cleanUrl($('#url').value);
  if (!url) { note('Enter the homepage\'s address, like http://192.168.5.105:8484', 'err'); $('#url').focus(); return; }
  // Must be asked for right here, in the click, or the browser refuses to show the prompt.
  let allowed = false;
  try { allowed = await api.permissions.request({ origins: [originPattern(url)] }); } catch (err) { note(String(err.message || err), 'err'); return; }
  if (!allowed) { note('The extension needs your permission to read from the homepage. Press Save again and choose Allow.', 'err'); return; }
  const minutes = Math.max(1, Math.min(1440, Math.round(Number($('#minutes').value) || DEFAULTS.minutes)));
  await api.storage.local.set({
    url,
    folder: $('#folder').value.trim() || DEFAULTS.folder,
    place: $('#place').value === 'other' ? 'other' : 'bar',
    which: ['home', 'internet', 'both'].includes($('#which').value) ? $('#which').value : 'home',
    groups: $('#groups').checked,
    hidden: $('#hidden').checked,
    keepOrder: $('#keepOrder').checked,
    minutes,
  });
  $('#url').value = url;
  $('#minutes').value = minutes;
  keeping = $('#keepOrder').checked;
  $('#keep-off').hidden = true;
  note('Saved. Syncing…', 'saved');
  const st = await api.runtime.sendMessage({ type: 'sync' });
  note(st && st.ok ? 'Saved and synced.' : 'Saved.', st && st.ok ? 'saved' : '');
  if (st) showStatus(st);
}

$('#save').addEventListener('click', () => { save(); });
// Enter in a box saves too (it is a key press, so the permission prompt is allowed).
$('#form').addEventListener('submit', (e) => { e.preventDefault(); save(); });

fill();
