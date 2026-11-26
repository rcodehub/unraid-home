'use strict';
/*
 * The address popup: click an address on the Visitors or Activity panel to see who it belongs to
 * (registry record and reverse DNS, looked up by the server) and everything this server recorded from it,
 * with links to look it up on other sites. Home network only, like those panels.
 * Uses $ / el / api / copyText / toast from app.js.
 */

const IP_KIND_LABELS = {
  visit: 'page loads', login_ok: 'sign-ins', login_fail: 'wrong passwords', lockout: 'lockouts', logout: 'sign-outs',
  blocked_geo: 'blocked: country', blocked_host: 'blocked: host name', blocked_rate: 'blocked: too many requests',
  blocked_origin: 'blocked: cross-site', blocked_edit: 'blocked: edit from outside', probe: 'scans',
  app_open: 'apps opened', password_changed: 'password changed', twofa_changed: 'two-factor changed', container_action: 'container actions',
};
const IP_BAD = (k) => k.startsWith('blocked_') || k === 'login_fail' || k === 'lockout' || k === 'probe';
const ipCountry = (() => {
  let names = null;
  try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* old browser */ }
  return (cc) => { try { return names && /^[A-Z]{2}$/.test(cc) ? `${names.of(cc)} (${cc})` : cc; } catch { return cc; } };
})();
const ipLooksLikeIp = (s) => /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(s) || (/^[0-9a-f:]+$/i.test(s) && s.includes(':'));
let ipCurrent = '';

// An address as a clickable link that opens the popup; anything else stays plain text.
function ipLink(ip) {
  const s = String(ip || '');
  if (!ipLooksLikeIp(s)) return document.createTextNode(s);
  const b = el('button', 'ip-link', s);
  b.type = 'button';
  b.title = 'Who is this? Click for details';
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ipOpen(s); });
  return b;
}

function ipWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
function ipDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function ipGrid(rows) {
  const dl = el('dl', 'ip-grid');
  for (const [k, v] of rows) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue; // eslint-disable-line no-continue
    const dd = el('dd');
    if (v instanceof Node) dd.append(v); else dd.textContent = Array.isArray(v) ? v.join(', ') : String(v);
    dl.append(el('dt', null, k), dd);
  }
  return dl;
}
function ipSection(title, ...children) {
  const s = el('section');
  s.append(el('h3', null, title), ...children);
  return s;
}
function ipChips(list, bad, label) {
  const box = el('div', 'ip-chips');
  for (const x of list) box.append(el('span', `ip-chip${bad && bad(x.name) ? ' bad' : ''}`, `${label ? label(x.name) : x.name} · ${x.count}`));
  return box;
}

function ipRender(d) {
  const body = $('#ip-body');
  body.replaceChildren();
  $('#ip-title').textContent = d.ip;

  // Who it belongs to
  if (!d.public) {
    body.append(ipSection('Whose address', el('p', 'ip-note', 'A private or home-network address: it belongs to a device on your own network (or a reserved range), so there is no public record to look up.')));
  } else {
    const r = d.rdap;
    const parts = [];
    if (r) {
      let abuse = r.abuseEmail;
      if (abuse) { const a = el('a', null, abuse); a.href = `mailto:${abuse}`; abuse = a; }
      parts.push(ipGrid([
        ['Network', [r.name, r.handle && r.handle !== r.name ? `(${r.handle})` : ''].filter(Boolean).join(' ')],
        ['Owner', r.org],
        ['Owner address', r.address],
        ['Country', r.country ? ipCountry(r.country) : ''],
        ['Range', r.range],
        ['Block', r.cidrs],
        ['Kind', r.type ? r.type.charAt(0) + r.type.slice(1).toLowerCase() : ''],
        ['Registry', r.registry],
        ['Registered', ipDate(r.registered)],
        ['Last changed', ipDate(r.changed)],
        ['Abuse contact', abuse],
        ['Reverse DNS', d.rdns && d.rdns.length ? d.rdns : 'none'],
      ]));
      if (r.remarks && r.remarks.length) parts.push(el('p', 'ip-note', r.remarks.join(' ')));
    } else {
      parts.push(el('p', 'ip-warn', d.rdapError || 'The registry record could not be fetched.'));
      if (d.rdns && d.rdns.length) parts.push(ipGrid([['Reverse DNS', d.rdns]]));
    }
    body.append(ipSection('Who it belongs to', ...parts));
  }

  // What this server saw from it
  const s = d.seen;
  if (!s) {
    body.append(ipSection('Seen by this server', el('p', 'ip-note', 'Visitor history is turned off, so nothing is recorded per address.')));
  } else if (!s.total && !s.olderEvents) {
    body.append(ipSection('Seen by this server', el('p', 'ip-note', 'Nothing recorded from this address in the visitor history.')));
  } else {
    const parts = [ipGrid([
      ['First seen', ipWhen(s.first)],
      ['Last seen', ipWhen(s.last)],
      ['Events', `${s.total}${s.olderEvents ? ` (and ${s.olderEvents} more on ${s.olderDays} older day${s.olderDays === 1 ? '' : 's'})` : ''}`],
      ['Came from', [s.remote ? `the internet (${s.remote})` : '', s.lan ? `your home network (${s.lan})` : ''].filter(Boolean).join(', ')],
      ['Countries', s.countries.map((c) => `${ipCountry(c.name)} · ${c.count}`)],
      ['Browsers', s.agents.map((a) => `${a.name} · ${a.count}`)],
    ])];
    if (s.kinds.length) parts.push(ipChips(s.kinds, IP_BAD, (k) => IP_KIND_LABELS[k] || k.replace(/_/g, ' ')));
    if (s.paths.length) {
      const p = el('div', 'ip-chips');
      for (const x of s.paths) { const c = el('code', 'ip-chip bad', `${x.name} · ${x.count}`); p.append(c); }
      parts.push(el('p', 'ip-note', 'Paths it tried that this app doesn\'t have (scanners looking for a way in):'), p);
    }
    if (s.recent.length) {
      const list = el('div', 'ip-events');
      for (const e of s.recent) {
        const what = IP_KIND_LABELS[e.kind] || e.kind.replace(/_/g, ' ');
        list.append(el('div', null, [ipWhen(e.t), what, e.path, e.detail].filter(Boolean).join(' · ')));
      }
      parts.push(list);
    }
    if (s.ipMode === 'masked') parts.push(el('p', 'ip-note', 'Addresses are recorded partly hidden (Settings → Visitor addresses), so this covers everyone in that block, not one machine.'));
    body.append(ipSection('Seen by this server', ...parts));
  }

  // Elsewhere
  if (d.public) {
    const links = el('div', 'ip-links');
    const enc = encodeURIComponent(d.ip);
    for (const [name, url, title] of [
      ['whois.com', `https://www.whois.com/whois/${enc}`, 'The full WHOIS record'],
      ['AbuseIPDB', `https://www.abuseipdb.com/check/${enc}`, 'Whether others have reported it for attacks or spam'],
      ['ipinfo.io', `https://ipinfo.io/${enc}`, 'Location, network and hosting provider'],
      ['Shodan', `https://www.shodan.io/host/${enc}`, 'What the machine itself is running'],
      ['BGP (Hurricane Electric)', `https://bgp.he.net/ip/${enc}`, 'Which network announces it'],
    ]) {
      const a = el('a', 'btn', name);
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = title;
      links.append(a);
    }
    body.append(ipSection('Look it up elsewhere', links, el('p', 'ip-note', 'These open the other site in a new tab and send it this address.')));
  }
}

async function ipOpen(ip) {
  const dlg = $('#ip-dialog');
  ipCurrent = ip;
  $('#ip-title').textContent = ip;
  $('#ip-body').replaceChildren(el('p', 'ip-note', 'Looking it up…'));
  if (!dlg.open) dlg.showModal();
  try {
    const d = await api('GET', `api/ipinfo?ip=${encodeURIComponent(ip)}`);
    if (ipCurrent === ip) ipRender(d);
  } catch (e) {
    if (ipCurrent === ip) $('#ip-body').replaceChildren(el('p', 'ip-warn', e.message));
  }
}

(function ipInit() {
  $('#ip-copy').addEventListener('click', async () => {
    try { await copyText(ipCurrent); toast(`Copied ${ipCurrent}`); } catch { toast('Couldn\'t copy it'); }
  });
}());
