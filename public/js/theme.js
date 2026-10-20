'use strict';
/*
 * Theme engine. Loaded in <head> so the saved theme is applied before the page paints (no flash).
 *
 * A theme is { id, name, light: {palette}, dark: {palette}, common: {...} }:
 *   palette  bg, bg2 (optional 2nd colour for a gradient), surface, text, muted, border, accent,
 *            titleColor + groupColor (optional)
 *   common   radius, borderWidth, shadow, density, font, titleSize, tileOpacity, tileBlur,
 *            bgImage, bgSize, bgDim, bgBlur, customCss
 * Applying a theme just sets CSS variables on <html>, so switching is instant.
 * Light/dark mode is a per-browser choice (localStorage), with a server-side default for new visitors.
 */
(function () {
  const COMMON_DEFAULTS = {
    radius: 12, borderWidth: 1, shadow: 'soft', density: 'comfortable', font: 'system', titleSize: 18,
    tileOpacity: 100, tileBlur: 0, bgImage: '', bgSize: 'cover', bgDim: 0, bgBlur: 0, customCss: '',
  };
  const PALETTE_KEYS = ['bg', 'bg2', 'surface', 'text', 'muted', 'border', 'accent', 'titleColor', 'groupColor'];

  const FONTS = {
    system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    rounded: 'ui-rounded, "SF Pro Rounded", Nunito, "Segoe UI", system-ui, sans-serif',
  };
  const SHADOWS = {
    none: 'none',
    soft: '0 1px 2px rgb(0 0 0 / .06), 0 2px 8px rgb(0 0 0 / .04)',
    strong: '0 4px 14px rgb(0 0 0 / .2), 0 1px 3px rgb(0 0 0 / .14)',
  };
  const DENSITY = {
    compact: { pad: '8px 12px', minh: '54px', gap: '8px' },
    comfortable: { pad: '12px 14px', minh: '68px', gap: '12px' },
    spacious: { pad: '16px 18px', minh: '84px', gap: '18px' },
  };

  const P = (bg, surface, text, muted, border, accent, extra) => ({ bg, surface, text, muted, border, accent, ...extra });

  const BUILTIN = [
    { id: 'default', name: 'Default',
      light: P('#f4f5f7', '#ffffff', '#1b1f24', '#667085', '#dde1e6', '#e8590c'),
      dark: P('#111317', '#1a1d23', '#e6e8eb', '#8b94a3', '#2c313a', '#e8590c'), common: {} },
    { id: 'midnight', name: 'Midnight',
      light: P('#eef2fb', '#ffffff', '#14213d', '#5c6b8a', '#d5ddf0', '#3b82f6'),
      dark: P('#0b1020', '#141b34', '#e6ebff', '#8a96bd', '#25305a', '#5aa2ff', { bg2: '#131a33' }), common: {} },
    { id: 'nord', name: 'Nord',
      light: P('#eceff4', '#ffffff', '#2e3440', '#5e6b81', '#d8dee9', '#5e81ac'),
      dark: P('#2e3440', '#3b4252', '#eceff4', '#a3adc2', '#4c566a', '#88c0d0'), common: {} },
    { id: 'dracula', name: 'Dracula',
      light: P('#f8f8f2', '#ffffff', '#282a36', '#6272a4', '#e1e1d8', '#7c4dff'),
      dark: P('#282a36', '#343746', '#f8f8f2', '#a6aecc', '#44475a', '#bd93f9'), common: {} },
    { id: 'solarized', name: 'Solarized',
      light: P('#fdf6e3', '#fffbf0', '#586e75', '#93a1a1', '#eee8d5', '#b58900'),
      dark: P('#002b36', '#073642', '#93a1a1', '#657b83', '#0f4452', '#2aa198'), common: {} },
    { id: 'forest', name: 'Forest',
      light: P('#eef3ec', '#ffffff', '#1d2b1f', '#607264', '#d3dfd0', '#2f9e44'),
      dark: P('#0f1a12', '#17241a', '#e3efe4', '#8aa38d', '#264030', '#51cf66', { bg2: '#16261a' }), common: { radius: 16 } },
    { id: 'rose', name: 'Rosé',
      light: P('#fdf1f4', '#ffffff', '#3a1f2b', '#8a6572', '#f3d5de', '#e64980'),
      dark: P('#1b1116', '#26181f', '#f6e7ec', '#b58b99', '#3d2530', '#f06595'), common: { radius: 18 } },
    { id: 'glass', name: 'Glass',
      light: P('#dfe9f5', '#ffffff', '#1b2230', '#55627a', '#ffffff', '#3b82f6', { bg2: '#f5dfe9' }),
      dark: P('#0d1224', '#1b2038', '#eef1ff', '#a2acd0', '#3a4170', '#7aa2ff', { bg2: '#2a1038' }),
      common: { tileOpacity: 55, tileBlur: 14, radius: 18 } },
    { id: 'contrast', name: 'High contrast',
      light: P('#ffffff', '#ffffff', '#000000', '#333333', '#000000', '#0044cc'),
      dark: P('#000000', '#000000', '#ffffff', '#dddddd', '#ffffff', '#ffd400'),
      common: { borderWidth: 2, shadow: 'none' } },
    { id: 'terminal', name: 'Terminal',
      light: P('#f2f5ee', '#f8faf4', '#1a2a14', '#4b6a3c', '#9fb88f', '#2f7d12'),
      dark: P('#050805', '#0a120a', '#7dff6a', '#3fa032', '#1f4d1a', '#39ff14'),
      common: { font: 'mono', radius: 0, shadow: 'none' } },
  ];

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode etc. */ } },
  };

  const root = document.documentElement;
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let serverMode = 'auto';
  let current = BUILTIN[0];
  let applied = [];
  let cssEl = null;

  /* ---- mode (per browser) ---- */
  const isMode = (v) => v === 'auto' || v === 'light' || v === 'dark';
  const modePref = () => { const v = store.get('uh-mode'); return isMode(v) ? v : serverMode; };
  const effectiveMode = () => { const p = modePref(); return p === 'auto' ? (mq && mq.matches ? 'dark' : 'light') : p; };

  /* ---- helpers ---- */
  function luminance(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 0;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // Only http(s) addresses and our own uploads ever reach a CSS url().
  function safeImageUrl(u) {
    if (typeof u !== 'string' || !u) return '';
    if (!/^https?:\/\//i.test(u) && !/^backgrounds\/[a-f0-9]{16}\.(png|jpe?g|webp|gif)$/.test(u)) return '';
    try { return new URL(u, document.baseURI).href; } catch { return ''; }
  }

  /* ---- apply ---- */
  function apply(theme, opts) {
    current = theme || BUILTIN[0];
    const mode = effectiveMode();
    root.dataset.mode = mode;
    root.style.colorScheme = mode;

    for (const n of applied) root.style.removeProperty(n);
    applied = [];
    const set = (n, v) => { root.style.setProperty(n, v); applied.push(n); };

    const p = current[mode] || {};
    const c = { ...COMMON_DEFAULTS, ...(current.common || {}) };

    if (p.bg) set('--bg', p.bg);
    set('--bg-fill', p.bg && p.bg2 ? `linear-gradient(135deg, ${p.bg}, ${p.bg2})` : 'var(--bg)');
    if (p.surface) {
      set('--surface', p.surface);
      set('--surface-2', 'color-mix(in srgb, var(--surface) 92%, var(--text))');
    }
    if (p.text) set('--text', p.text);
    if (p.muted) set('--muted', p.muted);
    if (p.border) set('--border', p.border);
    if (p.accent) { set('--accent', p.accent); set('--accent-text', luminance(p.accent) > 0.4 ? '#111111' : '#ffffff'); }
    if (p.titleColor) set('--title-color', p.titleColor);
    if (p.groupColor) set('--group-color', p.groupColor);

    const d = DENSITY[c.density] || DENSITY.comfortable;
    set('--radius', `${c.radius}px`);
    set('--bw', `${c.borderWidth}px`);
    set('--shadow', c.shadow === 'soft' && mode === 'dark' ? '0 1px 2px rgb(0 0 0 / .45), 0 2px 8px rgb(0 0 0 / .25)' : (SHADOWS[c.shadow] || SHADOWS.soft));
    set('--font', FONTS[c.font] || FONTS.system);
    set('--title-size', `${c.titleSize}px`);
    set('--tile-pad', d.pad);
    set('--tile-minh', d.minh);
    set('--gap', d.gap);
    set('--tile-alpha', `${c.tileOpacity}%`);
    set('--tile-blur', `${c.tileBlur}px`);

    const img = safeImageUrl(c.bgImage);
    root.classList.toggle('has-bg', !!img);
    if (img) {
      const size = c.bgSize === 'tile' ? 'auto' : c.bgSize;
      set('--bg-image', `url("${img.replace(/["\\\n\r]/g, encodeURIComponent)}")`);
      set('--bg-size', size);
      set('--bg-repeat', c.bgSize === 'tile' ? 'repeat' : 'no-repeat');
      set('--bg-blur', `${c.bgBlur}px`);
      set('--bg-dim', `${c.bgDim}%`);
    }

    if (!cssEl) { cssEl = document.createElement('style'); cssEl.id = 'theme-css'; document.head.append(cssEl); }
    cssEl.textContent = c.customCss || '';

    if (opts && opts.cache) store.set('uh-theme', JSON.stringify(current));
    window.dispatchEvent(new Event('uh-theme'));
  }

  function resolve(id, customs) {
    return (customs || []).find((t) => t.id === id) || BUILTIN.find((t) => t.id === id) || BUILTIN[0];
  }

  const mode = {
    pref: modePref,
    effective: effectiveMode,
    set(p) { if (isMode(p)) { store.set('uh-mode', p); apply(current); window.dispatchEvent(new Event('uh-mode')); } },
    toggle() { mode.set(effectiveMode() === 'dark' ? 'light' : 'dark'); },
    setServerDefault(m) { if (isMode(m) && m !== serverMode) { serverMode = m; apply(current); window.dispatchEvent(new Event('uh-mode')); } },
  };
  if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (modePref() === 'auto') { apply(current); window.dispatchEvent(new Event('uh-mode')); } });

  window.Theme = { BUILTIN, COMMON_DEFAULTS, PALETTE_KEYS, FONTS, apply, resolve, mode };

  // Paint with the last-used theme straight away; the real one arrives with the first data load.
  let cached = null;
  try { cached = JSON.parse(store.get('uh-theme') || 'null'); } catch { /* ignore */ }
  apply(cached && typeof cached === 'object' && cached.light ? cached : BUILTIN[0]);
})();
