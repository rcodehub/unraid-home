'use strict';
/*
 * The header clock. How it looks comes from the Settings page (CLOCK, CLOCK_FACE, CLOCK_24H,
 * CLOCK_SECONDS, CLOCK_DATE) through /api/home; the time itself is the viewer's own, from their device and
 * in their time zone. The markup is built once per look and then only the text and hands move, waking on
 * the next second (or the next minute when nothing shows seconds).
 */

const clockState = { key: '', cfg: null, parts: null, timer: 0 };
const CLOCK_SVG = 'http://www.w3.org/2000/svg';

function clockSvg(tag, attrs, cls) {
  const e = document.createElementNS(CLOCK_SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
  if (cls) e.setAttribute('class', cls);
  return e;
}

// An analog face drawn on a 100-unit square centred on 0,0, so the hands only ever need a rotate().
function clockFace(face, seconds) {
  const size = face === 'numbers' ? 40 : 34;
  const svg = clockSvg('svg', { viewBox: '-50 -50 100 100', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' }, 'clock-svg');
  svg.append(clockSvg('circle', { r: 46 }, 'clock-rim'));
  if (face === 'ticks') {
    for (let i = 0; i < 12; i++) {
      const major = i % 3 === 0;
      svg.append(clockSvg('line', { x1: 0, y1: -40, x2: 0, y2: major ? -31 : -35, transform: `rotate(${i * 30})` }, major ? 'clock-tick major' : 'clock-tick'));
    }
  } else if (face === 'numbers') {
    for (const [n, x, y] of [[12, 0, -29], [3, 30, 1], [6, 0, 31], [9, -30, 1]]) {
      const t = clockSvg('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, 'clock-num');
      t.textContent = String(n);
      svg.append(t);
    }
  }
  // With numbers on the face the hands stop short of them, so 12 / 3 / 6 / 9 stay readable.
  const reach = face === 'numbers' ? { h: -15, m: -21, s: -23 } : { h: -22, m: -34, s: -38 };
  const hour = clockSvg('line', { x1: 0, y1: 6, x2: 0, y2: reach.h }, 'clock-hand hour');
  const minute = clockSvg('line', { x1: 0, y1: 8, x2: 0, y2: reach.m }, 'clock-hand minute');
  svg.append(hour, minute);
  let second = null;
  if (seconds) { second = clockSvg('line', { x1: 0, y1: 10, x2: 0, y2: reach.s }, 'clock-hand second'); svg.append(second); }
  svg.append(clockSvg('circle', { r: 4 }, 'clock-pin'));
  return { svg, hour, minute, second };
}

const CLOCK_DATES = {
  short: { weekday: 'short', month: 'short', day: 'numeric' },
  long: { weekday: 'long', month: 'long', day: 'numeric' },
  numeric: { year: 'numeric', month: 'numeric', day: 'numeric' },
};

// Called from render() with what /api/home said. Cheap when nothing changed.
function clockSync(cfg) {
  const box = document.getElementById('clock');
  if (!box) return;
  const style = cfg && cfg.style;
  if (!style || style === 'off') {
    box.hidden = true;
    clearTimeout(clockState.timer);
    clockState.key = '';
    clockState.parts = null;
    return;
  }
  const key = JSON.stringify(cfg);
  if (key === clockState.key) return;
  clockState.key = key;
  clockState.cfg = cfg;

  box.hidden = false;
  box.className = `clock clock-${style}`;
  box.replaceChildren();
  let parts = {};
  if (style === 'analog' || style === 'both') { parts = clockFace(cfg.face, cfg.seconds); box.append(parts.svg); }
  const text = el('div', 'clock-text');
  if (style !== 'analog') { parts.time = el('span', 'clock-time'); text.append(parts.time); }
  if (CLOCK_DATES[cfg.date]) { parts.date = el('span', 'clock-date'); text.append(parts.date); }
  if (text.childNodes.length) box.append(text);

  parts.timeFmt = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric', minute: '2-digit', ...(cfg.seconds ? { second: '2-digit' } : {}),
    ...(cfg.h24 ? { hourCycle: 'h23' } : { hour12: true }),
  });
  parts.dateFmt = CLOCK_DATES[cfg.date] ? new Intl.DateTimeFormat(undefined, CLOCK_DATES[cfg.date]) : null;
  parts.fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: cfg.seconds ? 'medium' : 'short', ...(cfg.h24 ? { hourCycle: 'h23' } : {}) });
  clockState.parts = parts;
  clockTick();
}

function clockTick() {
  clearTimeout(clockState.timer);
  const p = clockState.parts;
  if (!p) return;
  const now = new Date();
  if (p.time) p.time.textContent = p.timeFmt.format(now);
  if (p.date) p.date.textContent = p.dateFmt.format(now);
  if (p.hour) {
    const h = now.getHours() % 12;
    const m = now.getMinutes();
    const s = now.getSeconds();
    p.hour.setAttribute('transform', `rotate(${h * 30 + m * 0.5})`);
    p.minute.setAttribute('transform', `rotate(${m * 6 + (p.second ? s * 0.1 : 0)})`);
    if (p.second) p.second.setAttribute('transform', `rotate(${s * 6})`);
  }
  const full = p.fullFmt.format(now);
  const box = document.getElementById('clock');
  box.title = full;
  box.setAttribute('aria-label', full);
  const ms = clockState.cfg.seconds
    ? 1000 - now.getMilliseconds()
    : 60000 - (now.getSeconds() * 1000 + now.getMilliseconds());
  clockState.timer = setTimeout(clockTick, ms + 15);
}

// A tab in the background can have its timers slowed; catch up as soon as it is looked at again.
document.addEventListener('visibilitychange', () => { if (!document.hidden) clockTick(); });
