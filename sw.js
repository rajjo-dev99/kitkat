// Two jobs: let the browser use several processor cores (needs special headers that
// GitHub Pages can't send), and keep the app working offline after the first visit.
const CACHE = 'kitkat-app-v3';

const FILES = ['./', 'style.css', 'app.js', 'config.js', 'audio.js', 'engine.js', 'encode.js', 'analyze.js', 'widen.js', 'vendor/lamejs.iife.js', 'fonts/archivo.woff2', 'icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(FILES.map((f) => c.add(f)))));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('kitkat-app-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(res.status === 204 || res.status === 304 ? null : res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const { request } = e, url = new URL(request.url);
  if (request.method !== 'GET') return;
  const engine = /\/onnxruntime-web@[\d.]+\//.test(url.pathname);

  if (engine) { // Versioned files never change: use the saved copy first.
    e.respondWith((async () => {
      const cache = await caches.open(CACHE), hit = await cache.match(url.href);
      if (hit) return hit;
      const res = await fetch(url.href, { mode: 'cors', credentials: 'omit' });
      if (res.ok) e.waitUntil(cache.put(url.href, res.clone()).catch(() => {}));
      return res;
    })());
    return;
  }
  // Model files are saved by the app itself.
  if (url.origin !== self.location.origin || url.pathname.endsWith('.onnx')) return;

  e.respondWith((async () => { // The app: newest version first, saved copy when offline.
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(request);
      if (res.ok && res.status === 200) e.waitUntil(cache.put(request, res.clone()).catch(() => {}));
      return isolate(res);
    } catch (err) {
      const hit = await cache.match(request, { ignoreSearch: true });
      if (hit) return isolate(hit);
      throw err;
    }
  })());
});
