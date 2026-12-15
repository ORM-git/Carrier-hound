/* CareerMonke service worker.
   Conservative strategy: precache only the offline fallback, cache-first for
   Next.js immutable static assets, network-first for page navigations with an
   offline fallback. Never caches API or Supabase responses. */
// Named after the deploy that installed this worker: the registrar registers /sw.js?v=<commit>, so a new deploy is a
// new cache name and the activate step can delete the previous build's cache. The constant "cm-sw-v1" this replaces
// could never be cleaned up.
const BUILD = (new URL(self.location.href).searchParams.get("v") || "unversioned").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64);
const VERSION = "cm-sw-" + BUILD;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(PRECACHE))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Claim FIRST, then delete the previous build's cache. A page that is open right now is still controlled by the old
  // worker and still loading chunks from the old cache; deleting it before this worker takes control would 404 those
  // chunks and break a reader mid-session. Once this worker controls the page, every request is served by VERSION or
  // the network, so the old cache is dead weight and safe to drop.
  event.waitUntil(
    self.clients
      .claim()
      .then(() => caches.keys())
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
      )
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // Immutable build assets: cache-first.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(VERSION).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ||
            fetch(request).then((res) => {
              if (res.ok) cache.put(request, res.clone());
              return res;
            })
        )
      )
    );
    return;
  }

  // Page navigations: network-first, offline fallback page.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_URL).then((hit) => hit || Response.error())
      )
    );
  }
});
