// Keeps the app itself (not your data) available offline.
// Network first (and past the browser's HTTP cache, which GitHub Pages lets hold files for ~10 minutes): when you're online you always get the newest files, so an update is never stuck behind a
// stale cache; when you're offline the last copy that loaded is used. Your list is not touched here: it
// comes from api.github.com, a different origin, which this worker leaves alone, and the page keeps its
// own offline copy of it.
const CACHE = 'todo-shell-v5';
const SHELL = ['./', 'index.html', 'schedule.js', 'projects.js', 'matrix.js', 'store-web.js', 'exchange.js', 'search.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))),
  );
});
