const CACHE_NAME = 'eki-pdf-v27';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-180.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png'
];

// librerías sin las que la app no arranca: se guardan al instalar para que funcione sin conexión
const LIBS = [
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.min.js',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.worker.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js'
];

// las llamadas a la IA y la voz en línea van siempre directas a la red
const NO_CACHE_HOSTS = ['googleapis.com', 'agnes-ai.com', 'groq.com', 'freellmapi.com', 'translate.google.com'];

// transformers.js ya guarda el modelo de voz en su propia caché: no duplicarlo
const isModel = (url) => /(^|\.)(huggingface\.co|hf\.co)$/.test(new URL(url).hostname);

const saveCopy = (request, response) => {
  const copy = response.clone();
  caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(APP_SHELL.map((u) => new Request(u, { cache: 'reload' })));
      await Promise.all(LIBS.map((url) => cache.add(new Request(url, { mode: 'cors' })).catch(() => {})));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // borrar solo versiones antiguas de la app, nunca la caché de la voz
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith('eki-pdf-') && n !== CACHE_NAME).map((n) => caches.delete(n))
      );
      // limpiar copias duplicadas del modelo guardadas por la versión anterior
      const cache = await caches.open(CACHE_NAME);
      const keys = await cache.keys();
      await Promise.all(keys.filter((r) => isModel(r.url)).map((r) => cache.delete(r)));
    })()
  );
  self.clients.claim();
});

// la página: primero red, y si no hay, la copia guardada
function pageFromNetwork(request) {
  return fetch(request)
    .then((response) => {
      if (response.ok) saveCopy(request, response);
      return response;
    })
    .catch(() => caches.match('/index.html'));
}

// estáticos y CDN: se sirve la caché al momento y se refresca por detrás
function assetFromCache(request) {
  return caches.match(request).then((cached) => {
    const fresh = fetch(request)
      .then((response) => {
        if (response && response.status === 200) saveCopy(request, response);
        return response;
      })
      .catch(() => cached || Response.error());
    return cached || fresh;
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const { hostname } = new URL(request.url);
  if (NO_CACHE_HOSTS.some((host) => hostname.includes(host))) return;

  if (isModel(request.url)) return;

  event.respondWith(request.mode === 'navigate' ? pageFromNetwork(request) : assetFromCache(request));
});
