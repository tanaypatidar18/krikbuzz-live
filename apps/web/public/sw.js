/* global self, caches */
// Krikbuzz Live Service Worker (Phase 9: PWA Shell + Wicket Push Notifications)
// Security rules:
// - NEVER cache POST/PUT/DELETE/PATCH requests.
// - NEVER cache /api/auth/*, /api/users/*, /api/admin/*, /api/push/*, chat, or private endpoints.
// - NEVER cache requests carrying an Authorization header.

const CACHE_VERSION = 'krikbuzz-shell-v3';
const STATIC_ASSETS = ['/', '/match/demo', '/manifest.json', '/icon.svg'];

const SENSITIVE_PATH_PREFIXES = ['/api/auth/', '/api/users/', '/api/admin/', '/api/push/'];

function isSensitiveUrl(url) {
  const path = url.pathname;
  if (SENSITIVE_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return true;
  }
  if (path.includes('/chat') || path.includes('/predictions/me') || path.includes('/ask')) {
    return true;
  }
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))),
      ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('Authorization')) return;
  if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache or intercept live API endpoints or WebSocket upgrades.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;
  if (isSensitiveUrl(url)) return;

  // Network-first for HTML pages; fall back to cached shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req, { ignoreSearch: true }).then((cached) => {
            if (cached) return cached;
            if (url.pathname.startsWith('/match/')) {
              return caches.match('/match/demo').then((m) => m || caches.match('/'));
            }
            return caches.match('/');
          }),
        ),
    );
    return;
  }

  // Only cache safe static assets (icons, manifest, Next static chunks).
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname === '/icon.svg' ||
    url.pathname === '/manifest.json'
  ) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              void caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

// Web Push handler for opted-in wicket notifications.
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Krikbuzz Live — WICKET!',
    body: 'A wicket has fallen in the live match.',
    url: '/match/demo',
    matchId: 'demo',
    seq: 0,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' ? parsed.body : payload.body,
          url:
            typeof parsed.url === 'string' && parsed.url.startsWith('/')
              ? parsed.url
              : '/match/demo',
          matchId: typeof parsed.matchId === 'string' ? parsed.matchId : 'demo',
          seq: typeof parsed.seq === 'number' ? parsed.seq : 0,
        };
      }
    } catch {
      // Use safe default text on malformed push payload.
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: `wicket-${payload.matchId}-${payload.seq}`,
      data: { url: payload.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/match/demo';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client && client.url.includes(targetUrl)) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
