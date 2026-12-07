/*
 * Dar Tawil service worker — deliberately small.
 *
 * It never caches pages: prices, stock and the back office must always come
 * fresh from the server. Its only jobs are to make the site installable and,
 * when a visitor opens the app with no connection, to show a branded
 * "you're offline" page instead of the browser's error screen.
 *
 * Bump VERSION whenever offline.html or the icons change.
 */
const VERSION = "v1";
const CACHE = `dar-tawil-${VERSION}`;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/pwa/icon-192.png", "/brand/logo-gold.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("dar-tawil-") && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The offline page's own images: network as usual, cache when offline.
  if (PRECACHE.includes(url.pathname) && url.pathname !== OFFLINE_URL) {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(url.pathname)) ?? Response.error()),
    );
    return;
  }

  if (request.mode !== "navigate") return;
  if (url.pathname.startsWith("/gestion") || url.pathname.startsWith("/api")) return;

  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match(OFFLINE_URL);
      return cached ?? Response.error();
    }),
  );
});
