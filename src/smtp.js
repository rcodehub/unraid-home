'use strict';
/*
 * Tiny SMTP sender (no dependencies): implicit TLS (port 465), STARTTLS (587) or plain (e.g. a local relay),
 * with AUTH PLAIN / LOGIN. Sends one plain-text message.
 */
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const clean = (s) => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`); // eslint-disable-line no-control-regex

function build({ from, to, subject, text }) {
  const domain = (from.split('@')[1] || 'localhost').replace(/[^\w.-]/g, '');
  const body = String(text).replace(/\r?\n/g, '\r\n');
  return [
    `From: ${from}`, `To: ${to.join(', ')}`, `Subject: ${encHeader(clean(subject))}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${domain}>`, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', 'Auto-Submitted: auto-generated', '',
    Buffer.from(body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'), '',
  ].join('\r\n');
}

module.exports = function sendMail(cfg, msg) {
  const { host, port, mode, user, pass, insecure } = cfg;
  return new Promise((resolve) => {
    let sock;
    let buf = '';
    let waiter = null;
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { sock && sock.destroy(); } catch { /* ignore */ } resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, error: 'timed out' }), 20000);

    const onData = (d) => {
      buf += d.toString('utf8');
      // a reply is complete when its last line is "NNN text" (no dash after the code)
      const lines = buf.split('\r\n');
      if (lines.length < 2) return;
      const last = lines[lines.length - 2];
      if (/^\d{3} /.test(last) || /^\d{3}$/.test(last)) {
        const text = buf; buf = '';
        if (waiter) { const w = waiter; waiter = null; w(text); }
      }
    };
    const read = () => new Promise((r) => { waiter = r; });
    const cmd = async (line, ok) => {
      if (line != null) sock.write(`${line}\r\n`);
      const r = await read();
      const code = Number(r.slice(0, 3));
      if (!ok.includes(code)) throw new Error(clean(r).slice(0, 160));
      return r;
    };
    const attach = (s) => { sock = s; s.on('data', onData); s.on('error', (e) => finish({ ok: false, error: e.code || e.message })); s.on('close', () => finish({ ok: false, error: 'connection closed' })); };

    const tlsOpts = { host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: !insecure };
    const run = async () => {
      await cmd(null, [220]);
      let ehlo = await cmd('EHLO server-home', [250]);
      if (mode === 'starttls') {
        await cmd('STARTTLS', [220]);
        sock.removeAllListeners('data'); sock.removeAllListeners('close');
        const raw = sock;
        const secure = tls.connect({ socket: raw, servername: tlsOpts.servername, rejectUnauthorized: !insecure });
        await new Promise((res, rej) => { secure.once('secureConnect', res); secure.once('error', rej); });
        attach(secure);
        ehlo = await cmd('EHLO server-home', [250]);
      }
      if (user) {
        if (/AUTH[^\r\n]*PLAIN/i.test(ehlo)) await cmd(`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, [235]);
        else { await cmd('AUTH LOGIN', [334]); await cmd(b64(user), [334]); await cmd(b64(pass), [235]); }
      }
      await cmd(`MAIL FROM:<${clean(msg.from).replace(/^.*<|>.*$/g, '')}>`, [250]);
      for (const t of msg.to) await cmd(`RCPT TO:<${clean(t)}>`, [250, 251]);
      await cmd('DATA', [354]);
      await cmd(`${build(msg)}\r\n.`, [250]);
      sock.write('QUIT\r\n');
      finish({ ok: true });
    };

    const start = () => run().catch((e) => {
      let m = e.message;
      if (/gmail|googlemail/i.test(host) && /\b(534|535)\b|application-specific|username and password not accepted/i.test(m)) {
        m = 'Gmail refused the login: it needs an app password, not your normal password. Make one at https://myaccount.google.com/apppasswords (2-Step Verification must be on first)';
      }
      finish({ ok: false, error: m });
    });
    if (mode === 'tls') { const s = tls.connect(tlsOpts, start); attach(s); } else { const s = net.connect({ host, port }, start); attach(s); }
  });
};
