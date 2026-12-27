const VERSION = "v935-merchant-payment-qr";
const STATIC_CACHE = `tpg-static-${VERSION}`;
// Reuse the preceding version’s image cache on upgrades. Menu upload URLs are unique.
const IMAGE_CACHE = "tpg-images-v931-category-picker";
const MAX_IMAGE_ENTRIES = 240;
const CORE = [
  "./", "./index.html", "./admin.html", "./pos.html", "./reports.html",
  "./style.css", "./admin.css?v=927", "./pos.css?v=931", "./reports.css?v=933",
  "./app.js", "./admin.js?v=932", "./pos.js?v=935", "./reports.js?v=933", "./stability.js",
  "./config.js", "./logo.png", "./manifest.webmanifest"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("tpg-") && ![STATIC_CACHE, IMAGE_CACHE].includes(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response && (response.ok || response.type === "opaque")) cache.put(request, response.clone());
    return response;
  } catch (_) {
    return (await cache.match(request)) || Response.error();
  }
}

function isPublicMenuImage(url) {
  return /^https?:$/.test(url.protocol) &&
    /\/storage\/v1\/object\/public\/[^/]+\/menus\//.test(url.pathname);
}
function isVersionedMenuImage(url) {
  return isPublicMenuImage(url) && /-\d{13}\.(?:jpe?g|png|webp)$/i.test(url.pathname);
}

let putsSinceTrim = 16, trimming = null;
function trimImageCache(cache, reserve = 0) {
  if (trimming) return trimming;
  trimming = (async () => {
    try {
      const keys = await cache.keys();
      const count = Math.max(reserve, keys.length - MAX_IMAGE_ENTRIES + reserve);
      await Promise.all(keys.slice(0, count).map(key => cache.delete(key)));
    } catch (_) {
      // Cache quota/access failures must not prevent image display.
    }
  })().finally(() => { trimming = null; });
  return trimming;
}
async function storeImage(cache, request, response) {
  try {
    await cache.put(request, response);
    if (++putsSinceTrim >= 16) {
      putsSinceTrim = 0;
      await trimImageCache(cache);
    }
  } catch (_) {
    // Free some older entries if storage is full; the original response still displays.
    await trimImageCache(cache, 12);
  }
}
async function imageResponse(event, url) {
  const request = event.request;
  let cache, cached;
  try {
    cache = await caches.open(IMAGE_CACHE);
    cached = await cache.match(request);
    if (cached?.type === "opaque" && request.mode !== "no-cors") cached = null;
  } catch (_) {
    return fetch(request);
  }
  const forceRefresh = request.cache === "reload" || request.cache === "no-store";
  // New uploads have a different timestamped path. Reuse these immediately,
  // without a background network request on every category switch.
  if (cached && !forceRefresh && isVersionedMenuImage(url)) return cached;

  // Revalidate unversioned images (logos, manually edited URLs) as before.
  const update = fetch(request).then(response => {
    if (request.cache !== "no-store" &&
        (response.ok || response.type === "opaque")) {
      const saved = storeImage(cache, request, response.clone());
      event.waitUntil(saved);
    }
    return response;
  }).catch(() => null);
  event.waitUntil(update.then(() => undefined));
  if (cached && !forceRefresh) return cached;
  return (await update) || cached || Response.error();
}

self.addEventListener("message", event => {
  if (event.data?.type !== "TPG_INVALIDATE_MENU_IMAGE") return;
  try {
    const url = new URL(event.data.url);
    if (!isPublicMenuImage(url)) return;
    event.waitUntil(caches.open(IMAGE_CACHE).then(cache => cache.delete(url.href)).catch(() => {}));
  } catch (_) {}
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);

  // Cache menu images even when they come from Supabase Storage (cross-origin).
  if (event.request.destination === "image") {
    event.respondWith(imageResponse(event, url));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (["document", "script", "style"].includes(event.request.destination)) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});
