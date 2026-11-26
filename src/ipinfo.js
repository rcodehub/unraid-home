'use strict';
/*
 * "Who is this address?" for the address popup on the Visitors and Activity panels.
 *
 *   - Registration: RDAP, the modern WHOIS, asked through rdap.org, which forwards to whichever registry
 *     (ARIN, RIPE, APNIC, LACNIC, AFRINIC) holds the address. Free, no key. Gives the network's name,
 *     owner, range, country, registration dates and abuse contact.
 *   - Reverse DNS: the name the address points back to, if any.
 *
 * Only public addresses are looked up; your own network's addresses never leave the server. Answers are
 * kept for a day so clicking around doesn't hammer anyone. RDAP_URL overrides the lookup address (tests).
 */
const net = require('net');
const dns = require('dns').promises;

const RDAP_URL = process.env.RDAP_URL || 'https://rdap.org/ip/';
const TTL_MS = 24 * 3600e3;
const MAX_CACHE = 500;
const cache = new Map(); // ip -> { at, value }

const PRIVATE = new net.BlockList();
for (const [a, b] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) {
  PRIVATE.addSubnet(a, b, 'ipv4');
}
for (const [a, b] of [['::', 127], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32]]) PRIVATE.addSubnet(a, b, 'ipv6');

// '' for something that isn't an address; otherwise the address in its plain form.
function normalize(raw) {
  let ip = String(raw || '').trim().replace(/^\[|\]$/g, '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');
  if (!net.isIP(ip)) return '';
  if (net.isIPv6(ip)) ip = ip.toLowerCase();
  return ip;
}
const isPublic = (ip) => !PRIVATE.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');

const short = (v, n = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n); // eslint-disable-line no-control-regex

// One field of a jCard: [['fn', {}, 'text', 'Amazon'], ...] -> 'Amazon'
function vcard(entity, field) {
  const rows = (entity && Array.isArray(entity.vcardArray) && Array.isArray(entity.vcardArray[1])) ? entity.vcardArray[1] : [];
  const r = rows.find((x) => Array.isArray(x) && x[0] === field);
  if (!r) return '';
  if (field === 'adr') {
    const raw = (r[1] && r[1].label) || (Array.isArray(r[3]) ? r[3].flat().join('\n') : r[3]) || '';
    return short(String(raw).split(/\s*\n\s*/).map((x) => x.trim()).filter(Boolean).join(', '), 300);
  }
  return short(Array.isArray(r[3]) ? r[3].join(' ') : r[3]);
}
function walkEntities(list, out = []) {
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object') continue; // eslint-disable-line no-continue
    out.push(e);
    walkEntities(e.entities, out);
  }
  return out;
}
const REGISTRIES = { 'whois.arin.net': 'ARIN', 'whois.ripe.net': 'RIPE NCC', 'whois.apnic.net': 'APNIC', 'whois.lacnic.net': 'LACNIC', 'whois.afrinic.net': 'AFRINIC' };

// The parts of an RDAP answer worth showing.
function parseRdap(j) {
  const ents = walkEntities(j.entities);
  const withRole = (role) => ents.filter((e) => Array.isArray(e.roles) && e.roles.includes(role));
  const owner = withRole('registrant')[0] || withRole('administrative')[0] || null;
  const abuse = withRole('abuse')[0] || null;
  const event = (action) => {
    const e = (Array.isArray(j.events) ? j.events : []).find((x) => x && x.eventAction === action);
    return e ? short(e.eventDate, 40) : '';
  };
  const cidrs = (Array.isArray(j.cidr0_cidrs) ? j.cidr0_cidrs : [])
    .map((c) => `${c.v4prefix || c.v6prefix}/${c.length}`).filter((c) => /^[0-9a-f.:]+\/\d+$/i.test(c)).slice(0, 8);
  const remarks = (Array.isArray(j.remarks) ? j.remarks : []).flatMap((r) => (Array.isArray(r.description) ? r.description : [])).map((x) => short(x)).filter(Boolean).slice(0, 4);
  return {
    name: short(j.name, 120),
    handle: short(j.handle, 120),
    range: j.startAddress && j.endAddress ? `${short(j.startAddress, 45)} – ${short(j.endAddress, 45)}` : '',
    cidrs,
    type: short(j.type, 60),
    country: /^[A-Z]{2}$/i.test(j.country || '') ? j.country.toUpperCase() : '',
    org: owner ? vcard(owner, 'fn') : '',
    address: owner ? vcard(owner, 'adr') : '',
    abuseEmail: abuse ? vcard(abuse, 'email') : '',
    abusePhone: abuse ? vcard(abuse, 'tel') : '',
    registry: REGISTRIES[String(j.port43 || '').toLowerCase()] || short(j.port43, 60),
    registered: event('registration'),
    changed: event('last changed'),
    remarks,
  };
}

async function rdap(ip) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${RDAP_URL}${encodeURIComponent(ip)}`, { redirect: 'follow', signal: ctl.signal, headers: { Accept: 'application/rdap+json, application/json' } });
    if (r.status === 404) return { error: 'No registry has a record for this address.' };
    if (r.status === 429) return { error: 'The registry is rate-limiting lookups right now. Try again in a minute.' };
    if (!r.ok) return { error: `The registry lookup failed (${r.status}).` };
    const text = await r.text();
    if (text.length > 2e6) return { error: 'The registry sent an answer too large to read.' };
    return { value: parseRdap(JSON.parse(text)) };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'The registry lookup timed out.' : `The registry lookup failed (${short(e.message, 80)}).` };
  } finally {
    clearTimeout(timer);
  }
}

async function reverseDns(ip) {
  try {
    const names = await Promise.race([dns.reverse(ip), new Promise((resolve) => { setTimeout(() => resolve([]), 3000).unref(); })]);
    return (names || []).map((n) => short(n, 253)).filter(Boolean).slice(0, 4);
  } catch { return []; }
}

/** { ip, public, rdap, rdapError, rdns } for a public address; just { ip, public: false } otherwise. */
async function lookup(raw) {
  const ip = normalize(raw);
  if (!ip) return null;
  if (!isPublic(ip)) return { ip, public: false };
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const [reg, rdns] = await Promise.all([rdap(ip), reverseDns(ip)]);
  const value = { ip, public: true, rdap: reg.value || null, rdapError: reg.error || '', rdns, at: new Date().toISOString() };
  if (!reg.error) { // keep good answers; let failures be retried
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(ip, { at: Date.now(), value });
  }
  return value;
}

module.exports = { lookup, normalize, isPublic, parseRdap };
