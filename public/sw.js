/**
 * CreateHub つぶやき PWA Service Worker
 * - アプリシェルのみ軽量キャッシュし、WordPress API は常にネットワーク優先で最新を取得
 */
const CACHE_NAME = 'eh-tweet-app-v10';
const APP_SHELL = ['./', './index.html', './manifest.json', './icon.svg', './icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') {
    return;
  }

  const url = new URL(req.url);
  // WordPress API・メディア・認証コールバック・別オリジンはキャッシュせずネットワーク優先
  if (
    url.pathname.includes('/wp-json/') ||
    url.pathname.includes('/wp-content/') ||
    url.search.includes('password=') ||
    url.search.includes('user_login=') ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
