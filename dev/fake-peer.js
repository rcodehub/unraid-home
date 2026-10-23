'use strict';
/*
 * Test helper only, never loaded by the app itself. Preloaded into the server by the tests
 * (NODE_OPTIONS=--require dev/fake-peer.js) so a connection from a loopback address can stand in for a
 * visitor on Tailscale or WireGuard, whose real addresses a test machine does not have.
 *
 *   FAKE_PEERS=127.0.0.2=100.101.1.2,127.0.0.3=10.253.0.5
 *
 * makes a connection from 127.0.0.2 look as if it came from 100.101.1.2, and so on.
 */
const net = require('net');

const map = new Map(String(process.env.FAKE_PEERS || '').split(',').filter(Boolean).map((p) => {
  const i = p.indexOf('=');
  return [p.slice(0, i), p.slice(i + 1)];
}));
const emit = net.Server.prototype.emit;
net.Server.prototype.emit = function patchedEmit(ev, sock, ...rest) {
  if (ev === 'connection' && sock && map.size) {
    const real = String(sock.remoteAddress || '').replace(/^::ffff:/, '');
    if (map.has(real)) Object.defineProperty(sock, 'remoteAddress', { value: map.get(real) });
  }
  return emit.call(this, ev, sock, ...rest);
};
