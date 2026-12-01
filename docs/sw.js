// Minimal service worker so Android offers "Install app". Network first; no offline caching of private data.
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {});
