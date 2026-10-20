'use strict';
// Fake SMTP server for tests: node dev/mock-smtp.js  (SMTP_MOCK_PORT, default 2525). GET-free: mails land in the log file SMTP_MOCK_OUT.
const net = require('net');
const fs = require('fs');
const out = process.env.SMTP_MOCK_OUT || 'mock-smtp.log';
net.createServer((s) => {
  let data = false, msg = '', buf = '';
  s.write('220 mock ESMTP\r\n');
  s.on('data', (d) => {
    buf += d.toString();
    let i;
    while (data ? (i = buf.indexOf('\r\n.\r\n')) >= 0 : (i = buf.indexOf('\r\n')) >= 0) {
      if (data) { msg += buf.slice(0, i); buf = buf.slice(i + 5); data = false; fs.appendFileSync(out, msg + '\n=====\n'); s.write('250 queued\r\n'); continue; }
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (/^EHLO/i.test(line)) s.write('250-mock\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (/^AUTH PLAIN/i.test(line)) { fs.appendFileSync(out, 'LINE ' + line + '\n'); s.write(Buffer.from(line.split(' ')[2], 'base64').toString() === '\0u\0p' ? '235 ok\r\n' : '535 bad\r\n'); }
      else if (/^(MAIL|RCPT)/i.test(line)) { fs.appendFileSync(out, 'LINE ' + line + '\n'); s.write('250 ok\r\n'); }
      else if (/^DATA/i.test(line)) { data = true; msg = ''; s.write('354 go\r\n'); }
      else if (/^QUIT/i.test(line)) { s.end('221 bye\r\n'); }
      else s.write('500 ?\r\n');
    }
  });
}).listen(Number(process.env.SMTP_MOCK_PORT || 2525), '127.0.0.1');
