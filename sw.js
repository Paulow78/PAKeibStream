/* Keibstream Cinema OS — Service Worker */

const CACHE_VERSION = 'keibstream-v3.2';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/base.css',
  './css/layout.css',
  './css/components.css',
  './css/player.css',
  './js/icons.js',
  './js/config.js',
  './js/storage.js',
  './js/sources.js',
  './js/remote.js',
  './js/casting.js',
  './js/player.js',
  './js/tv-nav.js',
  './js/ui.js',
  './js/app.js',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/favicon-64.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (
    request.headers.has('range') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/dlna/') ||
    /\.(m3u8|ts|mp4|mkv|webm|mov|avi)$/i.test(url.pathname)
  ) {
    return;
  }

  if (url.origin === self.location.origin) {
    const isCodeOrDoc = /\.(html|css|js|webmanifest)$/i.test(url.pathname) || url.pathname.endsWith('/');
    if (isCodeOrDoc) {
      // Network-first so app updates apply immediately, with offline cache fallback
      event.respondWith(
        fetch(request)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              const clone = res.clone();
              caches.open(CACHE_VERSION).then((c) => c.put(request, clone));
            }
            return res;
          })
          .catch(() => caches.match(request).then((c) => c || caches.match('./index.html')))
      );
      return;
    }

    // Images & static media: cache-first with background refresh
    event.respondWith(
      caches.match(request).then((cached) => {
        const net = fetch(request)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              const clone = res.clone();
              caches.open(CACHE_VERSION).then((c) => c.put(request, clone));
            }
            return res;
          })
          .catch(() => cached);
        return cached || net;
      })
    );
  }
});
