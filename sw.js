const CACHE_NAME = 'eki-pdf-v36';

// Lo imprescindible para arrancar sin conexión. Si algo de esto falla, la instalación falla
// y el service worker anterior sigue en marcha (así no se queda una versión a medias).
const CORE = [
  '/',
  '/manifest.json',
  '/libs/pdf.min.mjs',
  '/libs/pdf.worker.min.mjs',
  '/libs/pdf-lib.min.js'
];

// Extras: si alguno falta en el servidor no debe impedir la instalación
const EXTRAS = [
  '/privacidad.html',
  '/terminos.html',
  '/cookies.html',
  '/transparencia.html',
  '/licencias.html',
  '/voces/piper-local.js',
  '/libs/transformers.min.js',
  '/libs/ort/ort-wasm-simd-threaded.jsep.wasm',
  '/icon.svg',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-256.png',
  '/icon-384.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png'
];

// las llamadas a la IA y la voz en línea van siempre directas a la red
const NO_CACHE_HOSTS = ['googleapis.com', 'agnes-ai.com', 'groq.com', 'freellmapi.com', 'translate.google.com', 'openai.com', 'openrouter.ai', 'cloudflareinsights.com'];

// transformers.js ya guarda el modelo de voz en su propia caché: no duplicarlo
const isModel = (url) => /(^|\.)(huggingface\.co|hf\.co)$/.test(new URL(url).hostname);

// Cloudflare Pages redirige /index.html a /. Un navegador no acepta una respuesta
// "redirigida" para una navegación, así que se guarda una copia limpia.
async function clean(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), {
    status: 200,
    statusText: 'OK',
    headers: response.headers
  });
}

async function put(cache, url) {
  const response = await fetch(new Request(url, { cache: 'reload', redirect: 'follow' }));
  if (!response.ok) throw new Error(url + ' ' + response.status);
  await cache.put(url, await clean(response));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(CORE.map((u) => put(cache, u)));
      await Promise.all(EXTRAS.map((u) => put(cache, u).catch(() => {})));
    })()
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
      const cache = await caches.open(CACHE_NAME);
      const keys = await cache.keys();
      await Promise.all(keys.filter((r) => isModel(r.url)).map((r) => cache.delete(r)));
    })()
  );
  self.clients.claim();
});

// La página: red primero, pero con tiempo máximo. Sin conexión o con conexión muy mala
// se abre al instante la copia guardada. Primero la página pedida (p. ej. una página
// legal con ?l=xx) y solo si no está, la portada.
async function page(request) {
  const cache = await caches.open(CACHE_NAME);
  const fallback = async () =>
    (await cache.match(request, { ignoreSearch: true })) || (await cache.match('/')) || Response.error();
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
    ]);
    if (response && response.ok) cache.put('/', (await clean(response.clone())));
    return response.ok ? response : await fallback();
  } catch (e) {
    return fallback();
  }
}

// estáticos: se sirve la caché al momento y se refresca por detrás
async function asset(event) {
  const { request } = event;
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  const fresh = fetch(request)
    .then((response) => {
      if (response && response.status === 200) cache.put(request, response.clone());
      return response;
    })
    .catch(() => cached || Response.error());
  if (cached) {
    event.waitUntil(fresh.catch(() => {}));
    return cached;
  }
  return fresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (NO_CACHE_HOSTS.some((host) => url.hostname.includes(host))) return;
  if (isModel(request.url)) return;
  // las voces propias las guarda piper-local.js en su caché
  if (url.pathname.startsWith('/voces/') && !url.pathname.endsWith('/piper-local.js')) return;

  if (request.mode === 'navigate') event.respondWith(page(request));
  else if (url.origin === location.origin || /(^|\.)(jsdelivr\.net|gstatic\.com)$/.test(url.hostname)) event.respondWith(asset(event));
});
