// ============================================================
// SellIt – Service Worker  v1.1
// ============================================================
// CHANGES FROM v1.0:
//   • Removed duplicate '/index.html' from SHELL_ASSETS.
//     ('/' appeared once, '/index.html' appeared once explicitly,
//     and OFFLINE_URL = '/index.html' appeared a third time —
//     addAll() sees two distinct string keys that both fetch the
//     same resource, which is an InvalidStateError.)
//   • Wrapped cache.addAll() in try/catch with per-asset fallback.
//   • Split fetch strategy by resource type:
//       Navigation  → Network-first, rich offline fallback page
//       Shell CSS/JS → Cache-first (instant on 2G/3G)
//       CDN assets  → Cache-first (Lucide, Supabase JS)
//       Supabase API → Always pass-through (never cache auth/data)
//   • skipWaiting() moved inside waitUntil (runs after pre-cache).
//   • Activate posts SW_UPDATED to all clients → app.js shows
//     "Refresh for latest version" toast.
// ============================================================

const CACHE_NAME  = 'sellit-v1.1';
const OFFLINE_URL = '/';   // single canonical offline URL — no duplicate

// Pre-cache list: every entry must be a unique URL string.
// '/' and '/index.html' are different Request keys to addAll(),
// so we list only '/'. '/index.html' is intentionally omitted.
const SHELL_ASSETS = [
  '/',
  '/style.css',
  '/app.js',
  '/manifest.json',
];

// CDN origins whose assets should be served cache-first.
const CDN_ORIGINS = [
  'https://unpkg.com',
  'https://cdn.jsdelivr.net',
];


// ══════════════════════════════════════════════════════════════
// INSTALL
// ══════════════════════════════════════════════════════════════
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      try {
        // addAll() is atomic — one failure cancels the rest.
        await cache.addAll(SHELL_ASSETS);
        console.log('[SW] Shell pre-cached:', SHELL_ASSETS);
      } catch (err) {
        // Fallback: cache each asset independently so one missing
        // file (e.g. manifest.json not yet deployed) doesn't
        // abort the entire install.
        console.warn('[SW] addAll() failed, caching individually:', err.message);
        await Promise.allSettled(
          SHELL_ASSETS.map((url) =>
            cache.add(url).catch((e) =>
              console.warn('[SW] Skipping:', url, '-', e.message)
            )
          )
        );
      }

      // Skip waiting only after the caching attempt finishes.
      await self.skipWaiting();
    })()
  );
});


// ══════════════════════════════════════════════════════════════
// ACTIVATE – prune old caches, notify clients of update
// ══════════════════════════════════════════════════════════════
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME)
          .map((k) => {
            console.log('[SW] Deleting old cache:', k);
            return caches.delete(k);
          })
      );

      await self.clients.claim();

      // Notify every open tab: app.js listens for this and shows
      // a "New version available — Refresh" toast.
      const allClients = await self.clients.matchAll({ type: 'window' });
      allClients.forEach((c) =>
        c.postMessage({ type: 'SW_UPDATED', version: CACHE_NAME })
      );

      console.log('[SW] Active:', CACHE_NAME);
    })()
  );
});


// ══════════════════════════════════════════════════════════════
// FETCH – tiered strategy per resource type
// ══════════════════════════════════════════════════════════════
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET
  if (request.method !== 'GET') return;

  // ── Supabase API / Auth / Storage → always network ───────────
  // Caching auth tokens or product queries would serve stale data.
  if (
    url.hostname.endsWith('.supabase.co') ||
    url.hostname.endsWith('.supabase.in')
  ) return;

  // ── CDN assets (Lucide, Supabase JS) → Cache-First ───────────
  if (CDN_ORIGINS.some((o) => url.origin === o)) {
    event.respondWith(cdnCacheFirst(request));
    return;
  }

  // ── Same-origin static assets (CSS, JS, images) → Cache-First ─
  const ext = url.pathname.split('.').pop().toLowerCase();
  if (
    url.origin === self.location.origin &&
    ['css','js','png','jpg','jpeg','webp','svg','ico','json','woff','woff2'].includes(ext)
  ) {
    event.respondWith(sameOriginCacheFirst(request));
    return;
  }

  // ── Navigation (HTML) → Network-First ────────────────────────
  if (request.mode === 'navigate') {
    event.respondWith(navigationNetworkFirst(request));
    return;
  }

  // ── Everything else → Network-First with cache fallback ──────
  event.respondWith(genericNetworkFirst(request));
});


// ══════════════════════════════════════════════════════════════
// STRATEGIES
// ══════════════════════════════════════════════════════════════

async function cdnCacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const res = await fetch(request);
    // Opaque CDN responses have status 0 — still safe to cache.
    if (res && (res.status === 200 || res.type === 'opaque')) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, res.clone()); // fire-and-forget
    }
    return res;
  } catch (_) {
    return new Response('CDN asset unavailable offline.', { status: 503 });
  }
}

async function sameOriginCacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const res = await fetch(request);
    if (res && res.status === 200) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, res.clone());
    }
    return res;
  } catch (_) {
    return new Response('Asset unavailable offline.', { status: 503 });
  }
}

async function navigationNetworkFirst(request) {
  try {
    const res = await fetch(request);
    if (res && res.status === 200) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, res.clone());
    }
    return res;
  } catch (_) {
    // Try the requested URL, then the shell root, then inline HTML.
    const cached =
      (await caches.match(request)) ||
      (await caches.match(OFFLINE_URL));

    return cached || new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">
       <meta name="viewport" content="width=device-width,initial-scale=1">
       <title>SellIt – Offline</title>
       <style>
         body{margin:0;font-family:system-ui,sans-serif;background:#0f0f14;
              color:#f0f0f5;display:flex;flex-direction:column;align-items:center;
              justify-content:center;min-height:100vh;text-align:center;padding:2rem}
         h2{font-size:1.5rem;margin-bottom:.5rem}
         p{color:#9898b0;margin-bottom:1.5rem}
         button{padding:.7rem 1.4rem;background:#4f46e5;color:#fff;border:none;
                border-radius:10px;font-size:1rem;cursor:pointer}
       </style></head><body>
       <h2>You are offline</h2>
       <p>Check your connection and try again.</p>
       <button onclick="location.reload()">Retry</button>
       </body></html>`,
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function genericNetworkFirst(request) {
  try {
    const res = await fetch(request);
    if (res && res.status === 200) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, res.clone());
    }
    return res;
  } catch (_) {
    const cached = await caches.match(request);
    return cached || new Response('Unavailable offline.', { status: 503 });
  }
}


// ══════════════════════════════════════════════════════════════
// BACKGROUND SYNC (placeholder)
// ══════════════════════════════════════════════════════════════
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-products') {
    console.log('[SW] Background sync: sync-products');
  }
});


// ══════════════════════════════════════════════════════════════
// PUSH NOTIFICATIONS (placeholder)
// ══════════════════════════════════════════════════════════════
self.addEventListener('push', (event) => {
  const data = event.data
    ? event.data.json()
    : { title: 'SellIt', body: 'New activity on your listings!' };

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body:     data.body,
      icon:     'https://i.ibb.co/pj40LNsD/e8d82ccd-5ac6-4d44-a990-f38eb8c60fa0.jpg',
      badge:    'https://i.ibb.co/pj40LNsD/e8d82ccd-5ac6-4d44-a990-f38eb8c60fa0.jpg',
      tag:      'sellit-push',
      renotify: true,
    })
  );
});