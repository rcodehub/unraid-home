'use strict';
/*
 * A minimal ZIP writer (no dependencies), used to hand out the browser extension as one download.
 * Files are deflated; the archive puts everything under one top folder, so unzipping it gives the folder
 * you point "Load unpacked" at.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// DOS date/time, as ZIP stores it.
function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// Every file under `dir`, as paths relative to it with forward slashes, sorted.
function listFiles(dir, base = '') {
  const out = [];
  for (const ent of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue; // eslint-disable-line no-continue
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...listFiles(dir, rel));
    else if (ent.isFile()) out.push(rel);
  }
  return out.sort();
}

/**
 * zipDirectory('/app/extension', 'unraid-home-bookmarks') -> Buffer of a .zip holding
 * unraid-home-bookmarks/<every file in the folder>. A blank `top` puts the files at the root (a Firefox .xpi).
 *   exclude  file names (relative to dir) to leave out
 *   rename   { 'manifest.firefox.json': 'manifest.json' } — stored under another name
 */
function zipDirectory(dir, top, { exclude = [], rename = {} } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const skip = new Set(exclude);
  for (const rel of listFiles(dir)) {
    if (skip.has(rel)) continue; // eslint-disable-line no-continue
    const full = path.join(dir, rel);
    const data = fs.readFileSync(full);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const stored = rename[rel] || rel;
    const name = Buffer.from(top ? `${top}/${stored}` : stored, 'utf8');
    const crc = crc32(data);
    const { time, date } = dosTime(fs.statSync(full).mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);        // version needed
    local.writeUInt16LE(0x0800, 6);    // UTF-8 names
    local.writeUInt16LE(8, 8);         // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);      // made by
    central.writeUInt16LE(20, 6);      // needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);      // extra
    central.writeUInt16LE(0, 32);      // comment
    central.writeUInt16LE(0, 34);      // disk
    central.writeUInt16LE(0, 36);      // internal attrs
    central.writeUInt32LE(0, 38);      // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

module.exports = { zipDirectory, crc32 };
