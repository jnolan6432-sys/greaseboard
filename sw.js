// Keeps the app itself on the phone so it opens with no signal.
// With signal, the phone always asks GitHub for the newest files first, so an update shows the next
// time the app opens. With no signal (or a slow one), it falls back to the saved copy.
var CACHE = 'greaseboard-v14';
var FILES = ['./', 'index.html', 'app.css', 'app.js', 'core.js', 'route.js', 'calc.js', 'bol.js', 'pump.js', 'fonts/ebgaramond-regular.ttf', 'fonts/ebgaramond-bold.ttf', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(FILES.map(function (f) {
      return fetch(new Request(f, { cache: 'reload' })).then(function (res) { if (res.ok) return c.put(f, res); });
    }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;   // the sheet's web app goes straight to the network
  e.respondWith(caches.open(CACHE).then(function (c) {
    var net = fetch(e.request, { cache: 'no-cache' }).then(function (res) {
      if (res.ok) c.put(e.request, res.clone());
      return res;
    });
    var slow = new Promise(function (resolve) { setTimeout(resolve, 4000); });
    var cached = c.match(e.request, { ignoreSearch: true });
    // Newest from the network; the saved copy if there's no signal or the network takes over 4 seconds.
    return Promise.race([net.catch(function () { return null; }), slow.then(function () { return null; })]).then(function (res) {
      return res || cached.then(function (hit) { return hit || net; });
    });
  }));
});
