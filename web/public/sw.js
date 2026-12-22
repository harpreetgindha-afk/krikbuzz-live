// The service worker: a small script the browser keeps running for this site.
// Its one job here: keep a copy of the page's own files, so the page still opens with no network.
// It never touches the API or the WebSocket. Live data always comes from the server.
const CACHE = "krikbuzz-page-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add("/")));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Throw away copies made by an older version of this file.
  const tidy = caches.keys().then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))));
  event.waitUntil(tidy.then(() => self.clients.claim()));
});

// The page tells us which script and style files it is using, so they are saved on the first visit.
self.addEventListener("message", (event) => {
  if (Array.isArray(event.data)) event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(event.data)));
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const ourPageFile = event.request.method === "GET" && url.origin === location.origin && !url.pathname.startsWith("/api/") && url.pathname !== "/ws";
  if (!ourPageFile) return; // the browser handles it as usual

  // Network first, so a new version of the page shows at once. The saved copy is only for when that fails.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => (await caches.match(event.request)) ?? (await caches.match("/")) ?? Response.error()),
  );
});
