/* Keibstream — service worker
 * - Interface disponible hors ligne (coquille mise en cache à l'installation)
 * - Code et pages : réseau d'abord (3,5 s max), puis cache
 * - Images : cache d'abord, rafraîchi en arrière-plan
 * - Jamais de cache pour l'API du serveur, les flux vidéo et les requêtes Range
 */

const CACHE_VERSION = 'keibstream-v4.0.1';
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
  './js/util.js',
  './js/parse.js',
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
  './assets/icons/favicon-64.png',
  './assets/demo/keibstream-demo-backdrop.jpg',
  './assets/demo/keibstream-demo-poster.jpg',
  './assets/demo/keibstream-demo.fr.vtt',
  './assets/demo/keibstream-demo.en.vtt'
];

const NETWORK_TIMEOUT_MS = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // Un fichier manquant ne doit pas bloquer l'installation
    await Promise.all(SHELL_ASSETS.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)));
    // Les versions 3.x n'avaient pas de bouton « Mettre à jour » : on passe directement à la v4
    const keys = await caches.keys();
    if (keys.some((k) => k.startsWith('keibstream-v3'))) await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('keibstream-') && k !== CACHE_VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting' || (event.data && event.data.type === 'skipWaiting')) self.skipWaiting();
});

function isNeverCached(request, url) {
  return request.headers.has('range')
    || url.pathname.includes('/api/')
    || url.pathname.includes('/dlna/')
    || url.searchParams.has('k')
    || url.searchParams.has('token')
    || /\.(m3u8?|ts|m4s|mp4|m4v|mkv|webm|mov|avi|mp3|aac|flac)$/i.test(url.pathname);
}

async function putInCache(request, response) {
  if (!response || !response.ok || response.type !== 'basic') return;
  const cache = await caches.open(CACHE_VERSION);
  await cache.put(request, response);
}

async function networkFirst(request, isNavigation) {
  const fromCache = () => caches.match(request, { ignoreSearch: isNavigation })
    .then((hit) => hit || (isNavigation ? caches.match('./index.html') : undefined));
  try {
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS);
      fetch(request).then((res) => { clearTimeout(timer); resolve(res); }, (err) => { clearTimeout(timer); reject(err); });
    });
    if (response.ok && !isNavigation) putInCache(request, response.clone());
    if (response.ok && isNavigation) putInCache('./index.html', response.clone());
    return response;
  } catch (err) {
    const cached = await fromCache();
    if (cached) return cached;
    // Pas de réseau et rien en cache : on retente sans délai pour laisser le navigateur afficher son erreur
    return fetch(request);
  }
}

async function staleWhileRevalidate(event, request) {
  const cached = await caches.match(request);
  const refresh = fetch(request).then((res) => {
    putInCache(request, res.clone());
    return res;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => undefined));
    return cached;
  }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Les autres origines (serveur compagnon, CDN, Jellyfin…) passent sans intervention
  if (url.origin !== self.location.origin) return;
  if (isNeverCached(request, url)) return;

  const isNavigation = request.mode === 'navigate';
  if (isNavigation || /\.(html|css|js|mjs|json|webmanifest)$/i.test(url.pathname) || url.pathname.endsWith('/')) {
    event.respondWith(networkFirst(request, isNavigation));
    return;
  }
  if (/\.(png|jpe?g|webp|avif|gif|svg|ico|vtt|srt|woff2?)$/i.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});
