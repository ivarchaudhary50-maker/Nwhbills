const CACHE_NAME = 'rkp-billing-cache-v1'; // Name doesn't matter anymore, it self-cleans
const urlsToCache = [
  '/',
  '/index.html',
  '/app.js',
  '/manifest.json'
];

self.addEventListener('install', event => {
    // Instantly force the new service worker to take over, bypassing the wait state
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache => cache.addAll(urlsToCache))
    );
});

self.addEventListener('activate', event => {
    // Claim all open tabs immediately and wipe out ANY old caches instantly
    event.waitUntil(
        caches.keys().then(cacheNames => {
            return Promise.all(
                cacheNames.map(cacheName => {
                    if (cacheName !== CACHE_NAME) return caches.delete(cacheName);
                })
            );
        }).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    // NETWORK-FIRST STRATEGY: Always try to get the newest code from Vercel first.
    // If offline, fallback to the cache. This permanently stops the ?v= loop.
    if (event.request.method !== 'GET') return;
    
    event.respondWith(
        fetch(event.request).then(response => {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
            return response;
        }).catch(() => {
            return caches.match(event.request);
        })
    );
});
