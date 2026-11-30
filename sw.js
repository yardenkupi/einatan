// Offline support: keep the app and its data on the phone.
// Pages and data: network first (fresh when online), cache when offline. Libraries and fonts: cache first.
const CACHE = "einatan-v1";
const SHELL = [
  "./", "index.html", "config.js", "manifest.webmanifest", "kb.json", "principles.he.md",
  "icon-192.png", "icon-512.png", "apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;          // questions to the worker always go to the network
  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  const library = /cdnjs\.cloudflare\.com|fonts\.(googleapis|gstatic)\.com/.test(url.hostname);
  if (!sameOrigin && !library) return;

  if (library) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy));
      return res;
    })));
    return;
  }
  event.respondWith(fetch(request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy));
    }
    return res;
  }).catch(() => caches.match(request).then((hit) => hit || caches.match("index.html"))));
});
