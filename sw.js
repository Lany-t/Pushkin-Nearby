// Service worker «Пушкин рядом».
// Оболочка и фотографии мест кешируются заранее, чтобы прогулка не зависела от сети.
// После изменения списка файлов поднимите VERSION.

const VERSION = "v29-routing-guidance-fixes";
const SHELL_CACHE = `pushkin-shell-${VERSION}`;
const MEDIA_CACHE = `pushkin-media-${VERSION}`;

const SHELL_FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./map.js",
  "./routing.js",
  "./visit.js",
  "./sheet-gesture.js",
  "./sheet-layout.js",
  "./config.js",
  "./data.js",
  "./quiz.js",
  "./manifest.webmanifest",
  "./icons/192.png",
  "./icons/512.png",
  "./icons/maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
  "./assets/fonts/dela.woff2",
  "./assets/fonts/golos-400.woff2",
  "./assets/fonts/golos-700.woff2",
];

const MEDIA_FILES = [
  "./assets/photos/arbat53.jpg",
  "./assets/photos/kiprensky.jpg",
  "./assets/photos/monument1880.jpg",
  "./assets/photos/strastnoy.jpg",
  "./assets/photos/voznesenie.jpg",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(SHELL_FILES);
    const media = await caches.open(MEDIA_CACHE);
    await Promise.allSettled(MEDIA_FILES.map((file) => media.add(file)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key !== SHELL_CACHE && key !== MEDIA_CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isConfigProbe = url.pathname.endsWith("/config.js")
    || url.searchParams.has("key-check")
    || url.searchParams.has("diagnostic");

  if (isConfigProbe) {
    event.respondWith((async () => {
      try {
        return await fetch(request, { cache: "no-store" });
      } catch {
        return (await caches.match("./config.js")) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response && response.ok) {
        const bucket = /\/assets\/photos\//.test(url.pathname) ? MEDIA_CACHE : SHELL_CACHE;
        await caches.open(bucket).then((cache) => cache.put(request, response.clone()));
      }
      return response;
    } catch {
      if (request.mode === "navigate") {
        return (await caches.match("./index.html")) || Response.error();
      }
      return Response.error();
    }
  })());
});
