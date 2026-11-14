'use strict';
/*
 * Alerts. Channels are configured with environment variables (they hold secrets); which events send an alert
 * is chosen on the page (Edit mode -> Security) and saved in settings.json.
 *
 *   NOTIFY_NTFY_URL       full topic address, e.g. https://ntfy.sh/my-secret-topic  (NOTIFY_NTFY_TOKEN optional)
 *   NOTIFY_GOTIFY_URL     base address of your Gotify server                       (NOTIFY_GOTIFY_TOKEN = app token)
 *   NOTIFY_DISCORD_WEBHOOK  a Discord channel webhook address
 *   NOTIFY_WEBHOOK_URL    anything else: receives a JSON POST
 *   NOTIFY_SMTP_HOST (+ NOTIFY_SMTP_PORT, NOTIFY_SMTP_SECURITY=starttls|tls|none, NOTIFY_SMTP_USER, NOTIFY_SMTP_PASSWORD,
 *   NOTIFY_EMAIL_FROM, NOTIFY_EMAIL_TO)   email
 */
const http = require('http');
const https = require('https');

const sendMail = require('./smtp');
const env = (k) => (process.env[k] || '').trim();

const CATALOG = [
  { id: 'lockout', label: 'An address is locked out after repeated wrong passwords', def: true, prio: 4 },
  { id: 'login_new_country', label: 'Someone signs in from a country not seen before', def: true, prio: 4 },
  { id: 'login_ok', label: 'Every successful sign-in', def: false, prio: 3 },
  { id: 'login_fail', label: 'Every failed sign-in', def: false, prio: 3 },
  { id: 'password_changed', label: 'The password is changed', def: true, prio: 4 },
  { id: 'twofa_changed', label: 'Two-factor login is turned on or off', def: true, prio: 4 },
  { id: 'recovery_used', label: 'A two-factor recovery code is used', def: true, prio: 4 },
  { id: 'security_changed', label: 'The sign-in rules are changed (login on your network, session timeouts)', def: true, prio: 4 },
  { id: 'edit_blocked', label: 'Someone tries to change settings from outside your network', def: false, prio: 3 },
  { id: 'geo_blocked', label: 'A visitor is turned away by the country filter', def: false, prio: 2 },
  { id: 'uptime_down', label: 'A remote address stops answering', def: true, prio: 4 },
  { id: 'uptime_up', label: 'A remote address answers again', def: true, prio: 3 },
  { id: 'container_stopped', label: 'A container stops', def: false, prio: 3 },
  { id: 'update_available', label: 'A container has a newer image available', def: false, prio: 2 },
  { id: 'container_action', label: 'A container is started, stopped or restarted from this page', def: false, prio: 3 },
  { id: 'npm_created', label: 'Proxy hosts are created in Nginx Proxy Manager', def: false, prio: 2 },
  { id: 'npm_removed', label: 'Proxy hosts are removed from Nginx Proxy Manager', def: false, prio: 3 },
  { id: 'npm_renamed', label: 'An app gets a new internet address (renamed on the Proxies page)', def: false, prio: 2 },
  { id: 'cloudflare_changed', label: 'Cloudflare settings are changed by this app', def: false, prio: 3 },
];
const BY_ID = new Map(CATALOG.map((c) => [c.id, c]));

const ascii = (s, n) => String(s).replace(/[^\x20-\x7e]/g, '').slice(0, n); // eslint-disable-line no-control-regex

function post(url, { headers = {}, body, timeout = 8000 }) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { resolve({ ok: false, error: 'bad address' }); return; }
    if (!/^https?:$/.test(u.protocol)) { resolve({ ok: false, error: 'bad address' }); return; }
    const data = Buffer.from(body == null ? '' : body);
    const req = (u.protocol === 'https:' ? https : http).request({
      hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'POST', timeout,
      headers: { 'Content-Length': data.length, ...headers },
    }, (res) => { res.resume(); res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode })); });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
    req.end(data);
  });
}

module.exports = function createNotify({ events, selected, title, options }) {
  // Read settings through the Settings page when it is available, falling back to the container variable.
  const cfg = (k) => (options && options.BY_KEY.has(k) ? String(options.get(k) === undefined || options.get(k) === null ? '' : options.get(k)) : env(k)).trim();
  /*
   * The channels are rebuilt from the current settings every time they are used, not captured once, so
   * changing an alert setting on the Settings page works straight away. Building them is just making a few
   * closures, so doing it per send costs nothing worth measuring.
   */
  function build() {
  const env = cfg; // everything below resolves through the Settings page first
  const ch = {};
  const ntfy = env('NOTIFY_NTFY_URL');
  if (ntfy) {
    ch.ntfy = (m) => post(ntfy, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8', Title: ascii(m.title, 120) || 'Server Home', Priority: String(m.prio || 3),
        Tags: m.prio >= 4 ? 'warning' : 'information_source',
        ...(env('NOTIFY_NTFY_TOKEN') ? { Authorization: `Bearer ${env('NOTIFY_NTFY_TOKEN')}` } : {}),
      },
      body: m.body,
    });
  }
  const gotify = env('NOTIFY_GOTIFY_URL');
  if (gotify && env('NOTIFY_GOTIFY_TOKEN')) {
    ch.gotify = (m) => post(`${gotify.replace(/\/+$/, '')}/message`, {
      headers: { 'Content-Type': 'application/json', 'X-Gotify-Key': env('NOTIFY_GOTIFY_TOKEN') },
      body: JSON.stringify({ title: m.title, message: m.body, priority: (m.prio || 3) + 2 }),
    });
  }
  const discord = env('NOTIFY_DISCORD_WEBHOOK');
  if (discord) {
    ch.discord = (m) => post(discord, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `**${m.title}**\n${m.body}`.slice(0, 1900), allowed_mentions: { parse: [] } }),
    });
  }
  const hook = env('NOTIFY_WEBHOOK_URL');
  if (hook) {
    ch.webhook = (m) => post(hook, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: m.type, title: m.title, message: m.body, time: m.time, ip: m.ip, country: m.country }),
    });
  }

  const smtpHost = env('NOTIFY_SMTP_HOST');
  const mailTo = env('NOTIFY_EMAIL_TO').split(/[\s,;]+/).filter((x) => /^[^@\s]+@[^@\s]+$/.test(x));
  if (smtpHost && mailTo.length) {
    const port = parseInt(env('NOTIFY_SMTP_PORT'), 10) || (/^tls$/i.test(env('NOTIFY_SMTP_SECURITY')) ? 465 : 587);
    const sec = env('NOTIFY_SMTP_SECURITY').toLowerCase();
    const mode = ['tls', 'starttls', 'none'].includes(sec) ? sec : (port === 465 ? 'tls' : port === 25 ? 'none' : 'starttls');
    const user = env('NOTIFY_SMTP_USER');
    const from = env('NOTIFY_EMAIL_FROM') || user || `server-home@${smtpHost}`;
    ch.email = (m) => sendMail(
      { host: smtpHost, port, mode, user, pass: env('NOTIFY_SMTP_PASSWORD'), insecure: /^(1|true|yes|on)$/i.test(env('NOTIFY_SMTP_INSECURE_TLS')) },
      { from, to: mailTo, subject: m.title, text: m.body },
    );
  }

  return ch;
  }

  const channelsNow = build;
  const channels = () => Object.keys(build());
  const defaults = () => {
    const forced = env('NOTIFY_EVENTS');
    if (forced) return forced.split(/[\s,;]+/).filter((x) => BY_ID.has(x));
    return CATALOG.filter((c) => c.def).map((c) => c.id);
  };
  const chosen = () => { const s = selected(); return new Set(Array.isArray(s) ? s.filter((x) => BY_ID.has(x)) : defaults()); };

  function compose(e) {
    const c = BY_ID.get(e.type);
    const who = [e.ip, e.country && e.country !== 'XX' && e.remote ? e.country : ''].filter(Boolean).join(' · ');
    return {
      type: e.type, prio: c ? c.prio : 3, time: e.t, ip: e.ip, country: e.country,
      title: `${title() || 'Server Home'}: ${c ? c.label : e.type}`,
      body: [e.detail, who ? `From ${who}` : '', new Date(e.t).toUTCString()].filter(Boolean).join('\n'),
    };
  }

  // Never flood: one alert per event type+source per minute, and at most 30 an hour overall.
  const recent = new Map();
  const sent = [];
  let warnedFlood = 0;
  // `only` limits delivery to one channel, which is what the per-channel Test buttons use.
  async function deliver(m, only) {
    const out = {};
    const ch = channelsNow();
    if (only && !ch[only]) return { [only]: { ok: false, error: 'That alert channel is not set up yet. Fill its settings in and save first.' } };
    await Promise.all(Object.entries(ch).filter(([name]) => !only || name === only).map(async ([name, fn]) => {
      try { out[name] = await fn(m); } catch (err) { out[name] = { ok: false, error: err.message }; }
      if (!out[name].ok) console.error(`notify: ${name} failed (${out[name].error || out[name].status})`);
    }));
    return out;
  }

  events.on((e) => {
    if (!channels().length || !chosen().has(e.type)) return;
    const now = Date.now();
    const key = `${e.type}|${e.ip}|${e.detail}`;
    if (now - (recent.get(key) || 0) < 60e3) return;
    recent.set(key, now);
    if (recent.size > 2000) for (const [k, t] of recent) if (now - t > 60e3) recent.delete(k);
    while (sent.length && now - sent[0] > 3600e3) sent.shift();
    if (sent.length >= 30) {
      if (now - warnedFlood > 3600e3) { warnedFlood = now; deliver({ type: 'flood', prio: 3, title: `${title() || 'Server Home'}: alerts paused`, body: 'More than 30 alerts in an hour, so further ones are held back until it calms down.', time: e.t }); }
      return;
    }
    sent.push(now);
    deliver(compose(e));
  });

  return {
    channels, catalog: CATALOG, chosen: () => [...chosen()],
    // test() sends to every channel; test('email') sends to one.
    async test(only) {
      if (!only && !channels().length) return {};
      return deliver({
        type: 'test', prio: 3,
        title: `${title() || 'Server Home'}: test alert`,
        body: `If you can read this, ${only ? `${only} alerts` : 'alerts'} from Server Home reach you.`,
        time: new Date().toISOString(),
      }, only);
    },
  };
};
