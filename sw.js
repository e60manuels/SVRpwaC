const CACHE_NAME = 'svr-pwa-c-v1.7.179';
const MAP_CACHE_NAME = 'svr-pwa-c-tiles-v2';
const OLD_MAP_CACHE = 'svr-pwa-c-tiles';
const MAX_TILE_ENTRIES = 600;
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './offline.html',
  './css/local_style.css',
  './css/custom_styles.css',
  './css/MarkerCluster.css',
  './css/MarkerCluster.Default.css',
  './js/config.js',
  './js/app.js',
  './js/leaflet.markercluster.js',
  './js/pwa_install.js',
  './fonts/befalow.ttf',
  './manifest.json',
  './assets/Woonplaatsen_in_Nederland.csv',
  './icons/icon-192.webp',
  './icons/icon-512.png',
  './icons/logo-svr-DolVLS-h.svg',
  'https://code.jquery.com/jquery-3.6.0.min.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.2/css/fontawesome.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.2/css/solid.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.2/css/regular.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.2/css/brands.min.css',
  'https://unpkg.com/swiper/swiper-bundle.min.css',
  'https://unpkg.com/swiper/swiper-bundle.min.js'
];

function trimTileCache() {
  return caches.open(MAP_CACHE_NAME).then(cache => {
    return cache.keys().then(keys => {
      if (keys.length <= MAX_TILE_ENTRIES) return;
      const toDelete = keys.length - MAX_TILE_ENTRIES;
      const deletions = keys.slice(0, toDelete).map(req => cache.delete(req));
      return Promise.all(deletions);
    });
  });
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(ASSETS_TO_CACHE.map((url) => {
        return fetch(url, { cache: 'reload' }).then((response) => {
          if (response.ok) return cache.put(url, response);
        });
      }));
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          if (cache === OLD_MAP_CACHE) return caches.delete(cache);
          if (cache !== CACHE_NAME && cache !== MAP_CACHE_NAME) {
            return caches.delete(cache);
          }
        })
      );
    }).then(() => trimTileCache())
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (url.hostname.includes('svr-backend.e60-manuels.workers.dev') || url.pathname.includes('/api/')) {
    event.respondWith(fetch(event.request));
    return;
  }

  if (url.hostname.includes('tile.openstreetmap.org')) {
    event.respondWith(
      caches.open(MAP_CACHE_NAME).then((cache) => {
        return cache.match(event.request).then((cached) => {
          if (cached) return cached;
          const corsReq = new Request(event.request.url, { mode: 'cors', credentials: 'omit' });
          return fetch(corsReq).then((networkResponse) => {
            if (networkResponse && networkResponse.ok && (networkResponse.type === 'basic' || networkResponse.type === 'cors')) {
              cache.put(event.request, networkResponse.clone()).then(() => {
                if (cache.keys) {
                  cache.keys().then(keys => {
                    if (keys.length > MAX_TILE_ENTRIES) {
                      const excess = keys.length - MAX_TILE_ENTRIES;
                      keys.slice(0, excess).forEach(r => cache.delete(r));
                    }
                  });
                }
              });
              return networkResponse;
            }
            return networkResponse;
          }).catch(() => {
            return fetch(event.request).then(r => r).catch(() => undefined);
          });
        });
      })
    );
    return;
  }

  const isAppShell = event.request.mode === 'navigate' || 
                     url.pathname.endsWith('/index.html') || 
                     (url.origin === location.origin && url.pathname.endsWith('/'));

  if (isAppShell) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then(networkResponse => {
          return caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, networkResponse.clone());
            return networkResponse;
          });
        })
        .catch(() => {
          return caches.match('./index.html').then(response => {
            return response || caches.match('./offline.html');
          });
        })
    );
    return;
  }

  const isVersionedAsset = url.origin === location.origin && url.search.includes('v=');
  if (isVersionedAsset) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((networkResponse) => {
          return caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, networkResponse.clone());
            return networkResponse;
          });
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
    return;
  }

  if (url.origin !== location.origin) {
    if (event.request.method === 'GET' && ASSETS_TO_CACHE.includes(event.request.url)) {
      event.respondWith(
        caches.open(CACHE_NAME).then((cache) => {
          return cache.match(event.request).then((cached) => cached || fetch(event.request));
        })
      );
    } else {
      event.respondWith(fetch(event.request));
    }
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((response) => {
      return response || fetch(event.request).catch((error) => {
        throw error;
      });
    })
  );
});
