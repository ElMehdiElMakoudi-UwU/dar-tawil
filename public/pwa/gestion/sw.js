/*
 * Dar Tawil gestion service worker, scope /gestion.
 *
 * Like the public /sw.js it caches no business data: no page, no API answer,
 * no server action. Sales, stock and cash must always come from the server.
 * It only precaches its own offline page and icon, and shows that page when a
 * /gestion page is opened with no connection.
 *
 * Cache names start with "gestion-", never "dar-tawil-": the public worker
 * deletes every "dar-tawil-" cache but its own. Bump VERSION whenever
 * offline.html or the icon change.
 */
const VERSION = "v1";
const CACHE = `gestion-${VERSION}`;
const OFFLINE_URL = "/pwa/gestion/offline.html";
const ICON_URL = "/pwa/gestion/icon-192.png";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, ICON_URL]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith("gestion-") && key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The offline page's icon: network as usual, cache when offline.
  if (url.pathname === ICON_URL) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(ICON_URL)) ?? Response.error()));
    return;
  }

  if (request.mode !== "navigate") return;

  event.respondWith(fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) ?? Response.error()));
});
