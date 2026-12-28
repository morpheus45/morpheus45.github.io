// VOD2.0 est retiré : vide l'ancien cache, se désinstalle et renvoie les pages ouvertes vers /VOD/.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil((async () => {
  await caches.delete("pipsily-v220");
  await self.clients.claim();
  const pages = await self.clients.matchAll({ type: "window" });
  await self.registration.unregister();
  await Promise.all(pages.map(p => p.navigate(p.url.replace("/VOD2.0/", "/VOD/")).catch(() => {})));
})()));
