const CACHE = 'navarrete-v6';

// Al instalar, tomar el control enseguida
self.addEventListener('install', () => {
  self.skipWaiting();
});

// Al activar, limpiar versiones viejas del caché
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const nombres = await caches.keys();
      await Promise.all(
        nombres.filter((n) => n !== CACHE).map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

/*
 * Lo único que se cachea son los archivos que nunca cambian de
 * contenido para una misma dirección: lo que Next publica bajo
 * /_next/static con un hash en el nombre, y las imágenes y fuentes
 * sueltas.
 *
 * Todo lo demás —páginas, payloads de componentes, datos— lleva
 * adentro quién es el usuario y qué está pasando ahora, así que
 * guardarlo es lo que hacía que la caja siguiera mostrando al
 * operador anterior después de que entrara otro.
 */
const EXTENSIONES_FIJAS =
  /\.(?:css|js|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico)$/i;

function esArchivoFijo(url) {
  if (url.pathname.startsWith('/_next/static/')) return true;
  if (url.pathname.startsWith('/_next/image')) return false;
  return EXTENSIONES_FIJAS.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Nunca cachear llamadas a Supabase: los datos van por IndexedDB
  if (url.hostname.endsWith('.supabase.co')) return;

  // Solo nuestro propio origen
  if (url.origin !== self.location.origin) return;

  // Páginas: red primero, caché solo si no hay conexión
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const respuesta = await fetch(request);
          if (respuesta.ok) {
            const cache = await caches.open(CACHE);
            cache.put(request, respuesta.clone());
          }
          return respuesta;
        } catch {
          const cache = await caches.open(CACHE);
          return (
            (await cache.match(request)) ??
            (await cache.match('/caja')) ??
            new Response('Sin conexión', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        }
      })(),
    );
    return;
  }

  /*
   * Payload de componentes de Next: lleva el nombre del vendedor, la
   * sucursal y los datos de la sesión. Va siempre a la red, sin
   * caché. Es la petición que hace el navegador al tocar "Caja" en el
   * menú, en vez de recargar la página entera.
   */
  const esPayloadDeNext =
    url.searchParams.has('_rsc') ||
    request.headers.get('RSC') === '1' ||
    request.headers.get('Next-Router-Prefetch') === '1';

  if (esPayloadDeNext || !esArchivoFijo(url)) return;

  // Archivos con hash en el nombre: caché primero, son inmutables
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const enCache = await cache.match(request);
      if (enCache) return enCache;

      try {
        const respuesta = await fetch(request);
        if (respuesta.ok) cache.put(request, respuesta.clone());
        return respuesta;
      } catch {
        return new Response('', { status: 504 });
      }
    })(),
  );
});
