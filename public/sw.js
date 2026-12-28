/**
 * Service Worker Resmi PERFORMA ITPLN (PWA Android / iOS / Desktop & Notifikasi Layar Kunci OS).
 * Menggunakan strategi Network-First dengan fallback cache agar pembaruan kode selalu mutakhir,
 * sekaligus menangani pengiriman notifikasi sistem di luar aplikasi (layar HP / status bar).
 */
const CACHE_NAME = 'performa-itpln-pwa-v5';
const MAX_RUNTIME_CACHE_ENTRIES = 60;
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.svg',
  '/logo_pln.png',
];

async function trimRuntimeCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const excess = keys.length - maxEntries;
    let deleted = 0;
    for (const req of keys) {
      if ( deleted >= excess ) break;
      const pathname = new URL(req.url).pathname;
      if (SHELL_ASSETS.includes(pathname)) continue;
      await cache.delete(req);
      deleted += 1;
    }
  } catch {
    // Eviksi cache dilewati bila Cache Storage sedang sibuk
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => undefined),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      } catch {
        // Abaikan kegagalan pembersihan cache lama
      }
      await self.clients.claim();
      try {
        const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        allClients.forEach((client) => {
          client.postMessage({ type: 'SW_ACTIVATED', cacheName: CACHE_NAME });
        });
      } catch {
        // Abaikan jika gagal memberi tahu client
      }
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Jangan intercept endpoint API, stream SSE, service worker, version stamp deploy, atau berkas PDF berukuran besar
  if (
    url.pathname.startsWith('/api/')
    || url.pathname === '/version.json'
    || url.pathname === '/sw.js'
    || url.pathname.startsWith('/panduan/')
    || url.pathname.toLowerCase().endsWith('.pdf')
  ) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  const isDocumentOrManifest = request.mode === 'navigate'
    || url.pathname === '/'
    || url.pathname === '/index.html'
    || url.pathname === '/manifest.json';

  if (isDocumentOrManifest) {
    event.respondWith(
      fetch(new Request(request.url, { cache: 'no-store' }))
        .catch(async () => {
          const cached = await caches.match('/index.html');
          if (cached) return cached;
          return new Response('Mode Luring PERFORMA ITPLN', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME)
            .then(async (cache) => {
              await cache.put(request, clone);
              await trimRuntimeCache(CACHE_NAME, MAX_RUNTIME_CACHE_ENTRIES);
            })
            .catch(() => undefined);
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response('Mode Luring PERFORMA ITPLN', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }),
  );
});

async function displaySystemNotification(payload = {}) {
  const title = String(payload.title || 'PERFORMA ITPLN');
  const body = String(payload.body || payload.message || 'Ada pembaruan kinerja baru pada akun Anda.');
  const tag = String(payload.tag || `performa-notif-${Date.now()}`);
  const targetUrl = String(payload.url || payload.actionUrl || '/internal');
  const priority = String(payload.priority || 'IMPORTANT').toUpperCase();

  const options = {
    body,
    icon: '/logo_pln.png',
    badge: '/logo_pln.png',
    tag,
    renotify: true,
    requireInteraction: priority === 'URGENT',
    vibrate: priority === 'URGENT' ? [260, 90, 260, 90, 340] : [180, 80, 220],
    timestamp: Date.now(),
    data: {
      url: targetUrl,
      broadcastId: payload.broadcastId || null,
      createdAt: new Date().toISOString(),
    },
    actions: [
      { action: 'open', title: payload.actionLabel || 'Buka Portal Kinerja' },
      { action: 'dismiss', title: 'Tutup' },
    ],
  };

  return self.registration.showNotification(title, options);
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SHOW_OS_NOTIFICATION') {
    event.waitUntil(displaySystemNotification(data.payload || {}));
  } else if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .catch(() => undefined),
    );
  } else if (data.type === 'CHECK_UPDATE' && self.registration?.update) {
    event.waitUntil(self.registration.update().catch(() => undefined));
  }
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {
      title: 'Siaran Instruksi PERFORMA ITPLN',
      body: event.data ? event.data.text() : 'Instruksi baru dari Superadmin PRP.',
    };
  }
  event.waitUntil(displaySystemNotification(payload));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;

  const rawTargetUrl = String(event.notification?.data?.url || '').trim();
  const targetUrl = /^\/(?!\/)[^\r\n]*$/.test(rawTargetUrl) ? rawTargetUrl : '/internal';
  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windowClients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          if (typeof client.navigate === 'function') {
            try {
              await client.navigate(targetUrl);
            } catch {
              // Lanjutkan fokus dan postMessage bila navigasi langsung ditolak
            }
          }
          await client.focus();
          client.postMessage({
            type: 'NOTIFICATION_CLICK_NAVIGATE',
            url: targetUrl,
            broadcastId: event.notification?.data?.broadcastId || null,
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});
