'use strict';
// Minimal service worker: makes the page installable. Nothing is cached, so signed-in content never sits on disk.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Offline</title><body style="font:16px system-ui;background:#101114;color:#eee;display:grid;place-items:center;height:100vh;margin:0">Server Home is unreachable right now.',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
