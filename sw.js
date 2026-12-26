// Mis animes: guarda la página en el aparato para que se abra sin internet.
// Cambia VERSION cuando cambien los archivos básicos, para que se renueve la copia.
const VERSION = "v49";
const CACHE_PAGINA = "mis-animes-pagina-" + VERSION;
const CACHE_PORTADAS = "mis-animes-portadas";   // imágenes de los animes (AniList, MyAnimeList, Kitsu)
const MAX_PORTADAS = 600;

const BASICOS = [
  "/", "/img/fondo-movil.webp", "/img/fondo.webp", "/img/portada.webp",
  "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/favicon-32.png", "/apple-touch-icon.png"
];
const FIREBASE = "https://www.gstatic.com/firebasejs/10.14.1/";
const FIREBASE_ARCHIVOS = ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js"].map(f => FIREBASE + f);

self.addEventListener("install", ev => {
  ev.waitUntil((async () => {
    const cache = await caches.open(CACHE_PAGINA);
    await cache.addAll(BASICOS);
    // Firebase (para que la sesión y la nube arranquen sin internet). Si falla, no pasa nada.
    await Promise.all(FIREBASE_ARCHIVOS.map(url => cache.add(url).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", ev => {
  ev.waitUntil((async () => {
    const nombres = await caches.keys();
    await Promise.all(nombres
      .filter(n => n.startsWith("mis-animes-pagina-") && n !== CACHE_PAGINA)
      .map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

// Guarda una copia sin hacer esperar a nadie
async function guardarCopia(nombreCache, peticion, respuesta) {
  try {
    const cache = await caches.open(nombreCache);
    await cache.put(peticion, respuesta);
    if (nombreCache === CACHE_PORTADAS) {
      const claves = await cache.keys();
      for (let i = 0; i < claves.length - MAX_PORTADAS; i++) await cache.delete(claves[i]);
    }
  } catch (e) {}
}

self.addEventListener("fetch", ev => {
  const pet = ev.request;
  if (pet.method !== "GET") return;
  const url = new URL(pet.url);
  const mismaWeb = url.origin === self.location.origin;

  // Inicio de sesión, ajustes de Firebase y noticias: siempre directos a internet
  if (mismaWeb && (url.pathname.startsWith("/__/") || url.pathname.startsWith("/noticias/"))) return;

  // La página: se abre al momento con la copia guardada en el aparato y, a la vez, se descarga la última versión.
  // Si la descargada es distinta, se guarda y se avisa a la página («Hay una versión nueva · Actualizar»).
  // Sin copia guardada (la primera vez), se espera a internet.
  if (pet.mode === "navigate" || (mismaWeb && (url.pathname === "/" || url.pathname === "/index.html"))) {
    ev.respondWith((async () => {
      const cache = await caches.open(CACHE_PAGINA);
      const copia = await cache.match("/");
      const textoCopia = copia ? copia.clone().text() : Promise.resolve(null); // antes de entregar la copia
      const deInternet = (async () => {
        try {
          const resp = await fetch(pet, { cache: "no-store" });
          if (resp.ok) {
            const nueva = await resp.clone().text();
            const vieja = await textoCopia;
            await guardarCopia(CACHE_PAGINA, "/", resp.clone());
            if (vieja !== null && vieja !== nueva) {
              const clientes = await self.clients.matchAll({ type: "window" });
              clientes.forEach(c => c.postMessage({ tipo: "nueva-version" }));
            }
          }
          return resp;
        } catch (e) { return null; }
      })();
      if (copia) { ev.waitUntil(deInternet); return copia; }
      return (await deInternet) || Response.error();
    })());
    return;
  }

  // Archivos de Firebase (no cambian nunca: llevan la versión en el nombre)
  if (url.href.startsWith(FIREBASE)) {
    ev.respondWith((async () => {
      const cache = await caches.open(CACHE_PAGINA);
      const copia = await cache.match(pet);
      if (copia) return copia;
      const resp = await fetch(pet);
      if (resp.ok) ev.waitUntil(guardarCopia(CACHE_PAGINA, pet, resp.clone()));
      return resp;
    })());
    return;
  }

  // Imágenes, iconos y demás archivos de la página: la copia al momento, y se renueva por detrás
  const esImagenDeAnime = !mismaWeb && pet.destination === "image";
  if ((mismaWeb && pet.destination !== "") || esImagenDeAnime || (mismaWeb && url.pathname.startsWith("/img/"))) {
    const nombreCache = esImagenDeAnime ? CACHE_PORTADAS : CACHE_PAGINA;
    ev.respondWith((async () => {
      const cache = await caches.open(nombreCache);
      const copia = await cache.match(pet);
      const deInternet = fetch(pet).then(resp => {
        if (resp && (resp.ok || resp.type === "opaque")) ev.waitUntil(guardarCopia(nombreCache, pet, resp.clone()));
        return resp;
      }).catch(() => null);
      if (copia) { ev.waitUntil(deInternet); return copia; }
      return (await deInternet) || Response.error();
    })());
  }
  // Todo lo demás (AniList, MyAnimeList, Kitsu, Firebase…): directo a internet
});

// 🔔 Avisos de episodios nuevos (los manda el revisor automático de GitHub cada pocos minutos)
self.addEventListener("push", ev => {
  let d = {};
  try { d = ev.data ? ev.data.json() : {}; } catch (e) { d = { cuerpo: ev.data && ev.data.text() }; }
  ev.waitUntil(self.registration.showNotification(d.titulo || "📺 ¡Episodio nuevo!", {
    body: d.cuerpo || "Ya puedes ver el siguiente episodio.",
    icon: d.imagen || "/icon-192.png",
    badge: "/favicon-32.png",
    tag: d.tag || "episodio",
    data: { url: d.url || "/" }
  }));
});
self.addEventListener("notificationclick", ev => {
  ev.notification.close();
  const url = (ev.notification.data && ev.notification.data.url) || "/";
  ev.waitUntil((async () => {
    const ventanas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const abierta = ventanas.find(v => new URL(v.url).origin === self.location.origin);
    if (abierta) { await abierta.focus(); return; }
    await self.clients.openWindow(url);
  })());
});
