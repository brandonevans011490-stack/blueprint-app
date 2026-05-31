const CACHE_NAME = "concrete-blueprint-ai-v1";
const APP_SHELL = [
  "./",
  "./index.html",
  "./src/app.js",
  "./src/styles.css",
  "./manifest.webmanifest",
  "./public/icons/icon.svg",
  "./public/vendor/react.production.min.js",
  "./public/vendor/react-dom.production.min.js",
  "./public/vendor/jspdf.umd.min.js",
  "./public/vendor/opencv.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      return cached || fetch(event.request).then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      }).catch(() => caches.match("./index.html"));
    })
  );
});
