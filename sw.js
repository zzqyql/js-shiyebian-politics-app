const CACHE_NAME = 'js-syb-politics-v3';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './assets/icon.svg',
  './data/manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const coreUrls = CORE_ASSETS.map((path) => new URL(path, self.registration.scope).href);
    await cache.addAll(coreUrls);

    // Install 时一并缓存题库，避免“第一次联网打开后立刻离线”时没有题目。
    const dataManifestUrl = new URL('./data/manifest.json', self.registration.scope).href;
    const response = await cache.match(dataManifestUrl);
    if (response) {
      try {
        const manifest = await response.clone().json();
        const items = [...(manifest.politicsFiles || []), ...(manifest.currentAffairsMonths || [])];
        await Promise.all(items.map(async (item) => {
          if (!item?.file) return;
          const url = new URL(item.file, self.registration.scope).href;
          try {
            const dataResponse = await fetch(url);
            if (dataResponse.ok) await cache.put(url, dataResponse.clone());
          } catch (e) {
            // Keep the core app installable even if one optional dataset is unavailable.
          }
        }));
      } catch (e) {
        // The app will show a retry screen if the data manifest itself is malformed.
      }
    }

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('js-syb-politics-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;

  if (requestUrl.pathname.includes('/data/')) {
    // Prefer fresh JSON, then use the installed cache when offline.
    event.respondWith((async () => {
      try {
        const response = await fetch(event.request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(event.request, response.clone());
        }
        return response;
      } catch (e) {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        return new Response('题库暂时无法载入，请联网后重试。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(event.request);
    return cached || fetch(event.request);
  })());
});
