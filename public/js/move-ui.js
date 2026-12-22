'use strict';
/*
 * Moving apps between groups and pages in Edit mode: the "Add apps" window on each group, and dropping a tile on
 * a page's tab. Uses el / api / act / state / $ / toast / toggleActionMenu from app.js and h() from theme-ui.js.
 */

const mv = { group: '', picked: new Set() };
const mvKey = (i) => `${i.kind}:${i.id}`;
const hasPages = () => (state.data.pages || []).length > 1;
const placeOf = (g) => (hasPages() ? `${state.pageOf(g)} › ${g}` : g);
const apps = (n) => `${n} app${n === 1 ? '' : 's'}`;

async function moveItems(items, group, page) {
  await act(async () => {
    await api('PUT', 'api/move', { items: items.map((i) => ({ kind: i.kind, id: i.id })), group });
    toast(`Moved ${items.length === 1 ? items[0].name : apps(items.length)} to “${group}”${page ? ` on ${page}` : ''}`);
  });
}

/* ---- the window ---- */
function addAppsOpen(group) {
  mv.group = group; mv.picked = new Set();
  $('#move-title').textContent = `Add apps to “${group}”`;
  $('#move-search').value = '';
  moveList();
  $('#move-dialog').showModal();
}

function moveList() {
  const q = $('#move-search').value.trim().toLowerCase();
  const items = allItems().filter((i) => i.group !== mv.group && (!q || [i.name, i.group, i.id].some((v) => v && String(v).toLowerCase().includes(q))));
  const by = new Map();
  for (const g of state.data.groups) { const l = items.filter((i) => i.group === g); if (l.length) by.set(g, l.sort((a, b) => a.name.localeCompare(b.name))); }
  // Page by page, in the order they are on the screen.
  const order = [...by.keys()].sort((a, b) => (hasPages() ? state.data.pages.indexOf(state.pageOf(a)) - state.data.pages.indexOf(state.pageOf(b)) : 0));
  const row = (i) => {
    const cb = h('input', { type: 'checkbox' });
    cb.checked = mv.picked.has(mvKey(i));
    cb.addEventListener('change', () => { if (cb.checked) mv.picked.add(mvKey(i)); else mv.picked.delete(mvKey(i)); moveCount(); });
    return h('label', { class: 'mv-item' }, cb, iconEl(i), h('span', {}, i.name), i.hidden ? h('em', {}, 'removed from the page') : null);
  };
  const none = h('p', { class: 'hint' }, q ? 'No apps match.' : 'Every app is in this group already.');
  $('#move-body').replaceChildren(...(order.length ? order.map((g) => h('fieldset', { class: 'mv-group' }, h('legend', {}, placeOf(g)), by.get(g).map(row))) : [none]));
  moveCount();
}

function moveCount() {
  const n = mv.picked.size, b = $('#move-save');
  b.disabled = !n;
  b.textContent = n ? `Move ${apps(n)} here` : 'Move here';
}

$('#move-search').addEventListener('input', moveList);
$('#move-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }); // searching, not moving
$('#move-cancel').addEventListener('click', () => $('#move-dialog').close());
$('#move-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const items = allItems().filter((i) => mv.picked.has(mvKey(i)));
  $('#move-dialog').close();
  if (items.length) moveItems(items, mv.group, hasPages() ? state.pageOf(mv.group) : '');
});

/* ---- dropping a tile on a page's tab ---- */
function tabDrop(tab, page) {
  const ours = (e) => state.edit && page !== state.page && e.dataTransfer && [...e.dataTransfer.types].includes(DRAG_TYPE);
  tab.addEventListener('dragover', (e) => { if (!ours(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; tab.classList.add('drop-target'); });
  tab.addEventListener('dragleave', () => tab.classList.remove('drop-target'));
  tab.addEventListener('drop', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    tab.classList.remove('drop-target');
    let t;
    try { t = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); } catch { return; }
    const item = allItems().find((i) => i.kind === t.kind && i.id === t.id);
    if (!item) return;
    const fresh = () => {
      const name = (prompt(`Name for a new group on “${page}”`, item.group) || '').trim();
      if (!name) return;
      act(async () => {
        const r = await api('POST', 'api/groups', { name, page });
        if (!r.isNew && r.page !== page) { toast(`“${r.name}” is already on the page “${r.page}”. Pick another name.`); return; }
        await api('PUT', 'api/move', { items: [{ kind: item.kind, id: item.id }], group: r.name });
        toast(`Moved ${item.name} to “${r.name}” on ${page}`);
      });
    };
    const groups = state.data.groups.filter((g) => state.pageOf(g) === page);
    if (!groups.length) { fresh(); return; }
    toggleActionMenu(tab, [...groups.map((g) => ({ label: g, sub: `Move ${item.name} here`, fn: () => moveItems([item], g, page) })), { label: 'New group…', sub: `On ${page}`, fn: fresh }]);
  });
}
