const CACHE_NAME = "studyanki-pwa-v5";

const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./config.js",
  "./css/styles.css",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./vendor/katex.min.css",
  "./vendor/katex.min.js",
  "./vendor/jszip.min.js",
  "./vendor/sql-wasm.js",
  "./vendor/sql-wasm.wasm",
  "./js/app.js",
  "./js/utils.js",
  "./js/seedData.js",
  "./js/storage.js",
  "./js/googleAuth.js",
  "./js/driveApi.js",
  "./js/apkgEngine.js",
  "./js/ankiParser.js",
  "./js/duplicateChecker.js",
  "./js/qualityLinter.js",
  "./js/planner.js",
  "./js/aiClient.js",
  "./js/ankiPreview.js",
  "./js/components/dashboard.js",
  "./js/components/docUploadModal.js",
  "./js/components/studio.js",
  "./js/components/review.js",
  "./js/components/planner.js",
  "./js/components/importer.js",
  "./js/components/settings.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS.map((u) => new Request(u, { cache: "no-cache" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Heavy immutable vendor/icon assets: cache-first
  if (url.pathname.includes("/vendor/") || url.pathname.includes("/icons/")) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // App HTML/CSS/JS: network-first so updates apply immediately, with offline cache fallback
  event.respondWith(
    fetch(new Request(req, { cache: "no-cache" }))
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || (req.mode === "navigate" ? caches.match("./index.html") : undefined)))
  );
});
