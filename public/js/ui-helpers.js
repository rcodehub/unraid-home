'use strict';
/*
 * Test branch: the page's dialogs are UI SDK <ui-dialog> elements (registered by js/ui-sdk.js, a module
 * that loads after these scripts). Open and close them through these, never by setting `open` before the
 * element is defined: a property set on an element that hasn't upgraded yet would hide the real one.
 * Where focus goes on opening is set by `initial-focus` on each dialog's content in index.html.
 */
async function dlgOpen(d) {
  await customElements.whenDefined('ui-dialog');
  d.open = true;
}
function dlgClose(d) {
  if (d.open) d.open = false;
}

/*
 * A choice of one out of a few (UI SDK segmented control): arrow keys move between the items and a
 * highlight slides to the chosen one. items: [[value, label, title?], …]. onChange gets the new value when
 * the person picks one (not when the page sets it with uiSetValue).
 */
function uiSegmented(label, items, value, onChange, cls) {
  const c = document.createElement('ui-segmented-control');
  c.className = `tp-seg${cls ? ` ${cls}` : ''}`;
  c.setAttribute('aria-label', label);
  if (value != null) c.setAttribute('value', value);
  c.append(document.createElement('ui-segmented-control-indicator'));
  for (const [v, text, title] of items) {
    const it = document.createElement('ui-segmented-control-item');
    it.setAttribute('value', v);
    it.textContent = text;
    if (title) it.title = title;
    c.append(it);
  }
  if (onChange) c.addEventListener('valuechange', (e) => onChange(e.detail.value));
  return c;
}
// Set a UI SDK element's value from code (the attribute is live, and works before the element is defined).
function uiSetValue(elm, v) {
  if (elm && elm.getAttribute('value') !== String(v)) elm.setAttribute('value', String(v));
}

// An on/off switch (UI SDK switch) inside a label with its text. onChange gets true or false.
function uiSwitch(id, on, text, onChange) {
  const sw = document.createElement('ui-switch');
  if (id) sw.id = id;
  if (on) sw.setAttribute('checked', '');
  sw.append(document.createElement('ui-switch-thumb'));
  if (onChange) sw.addEventListener('checkedchange', (e) => onChange(e.detail.value === true));
  const wrap = document.createElement('label');
  wrap.className = 'set-switch';
  wrap.append(sw, text);
  return wrap;
}
