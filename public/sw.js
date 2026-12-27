/* SevaAngan Offline-First Service Worker (tiny shell cache for 3G phones) */
var CACHE_NAME = 'sevaangan-shell-v10';
var SHELL_FILES = [
  '/',
  '/style.css',
  '/idb.js',
  '/firebase-auth.js',
  '/app.js',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL_FILES).catch(function () {
        return Promise.resolve();
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (k) {
            return k !== CACHE_NAME && k !== 'sevaangan-fonts-v1';
          })
          .map(function (k) {
            return caches.delete(k);
          })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);

  // Google Fonts: Cache-first so Devanagari renders cleanly offline
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open('sevaangan-fonts-v1').then(function (cache) {
        return cache.match(req).then(function (cached) {
          if (cached) return cached;
          return fetch(req)
            .then(function (res) {
              if (res && (res.status === 200 || res.type === 'opaque')) {
                cache.put(req, res.clone());
              }
              return res;
            })
            .catch(function () {
              return cached;
            });
        });
      })
    );
    return;
  }

  // API calls: never cache mutations/private records in SW; IndexedDB handles offline data
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Navigation / shell assets: stale-while-revalidate with offline fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then(function (cached) {
        var fetchPromise = fetch(req)
          .then(function (res) {
            if (res && res.status === 200) {
              var clone = res.clone();
              caches.open(CACHE_NAME).then(function (cache) {
                cache.put(req, clone);
              });
            }
            return res;
          })
          .catch(function () {
            if (req.mode === 'navigate') {
              return caches.match('/');
            }
            return cached;
          });
        return cached || fetchPromise;
      })
    );
  }
});
