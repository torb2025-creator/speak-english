/* Speak English — vocabulary page service worker */
var VERSION = 'test1';
var CACHE = 'vocab-' + VERSION;
var SHELL = [
  './',
  './index.html',
  './app.js?v=14',
  './words.json',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './s1.webp',
  './s2.webp',
  './s3.webp',
  './s4.webp'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(SHELL.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k.indexOf('vocab-') === 0 && k !== CACHE) return caches.delete(k);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data === 'skip-waiting') self.skipWaiting();
});

function put(req, res) {
  if (!res || res.status !== 200 || res.type === 'opaque') return res;
  var copy = res.clone();
  caches.open(CACHE).then(function (c) { c.put(req, copy); });
  return res;
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;
  if (self.__OFFLINE_TEST__) { /* test build: no network at all */ }

  if (req.mode === 'navigate') {
    // fresh when online (with a short grace), cached copy when the network is slow or off
    e.respondWith(new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        caches.match('./index.html').then(function (hit) { if (hit && !settled) { settled = true; resolve(hit); } });
      }, 2500);
      Promise.reject(new Error('offline-test')).then(function (res) {
        clearTimeout(timer);
        put('./index.html', res.clone());
        if (!settled) { settled = true; resolve(res); }
      }).catch(function () {
        clearTimeout(timer);
        caches.match('./index.html').then(function (hit) {
          if (settled) return;
          settled = true;
          resolve(hit || new Response('offline', { status: 503 }));
        });
      });
    }));
    return;
  }

  e.respondWith(
    caches.match(req, { ignoreSearch: false }).then(function (hit) {
      var net = Promise.reject(new Error('offline-test')).then(function (res) { return put(req, res); }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
