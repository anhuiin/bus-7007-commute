"use strict";
// 화면 파일을 통째로 담아 두고 거기서 연다. 파일이 하나라도 바뀌면 build_site.py 가 VERSION 을 바꾸고,
// 브라우저는 다음에 열 때 뒤에서 새 판을 받아 그다음부터 새 판으로 연다.
const PREFIX = "bus-7007-";
const VERSION = PREFIX + "60e496aae13d";
const FILES = ["./", "app.js", "data.json", "icon-192.png", "icon-512.png", "manifest.webmanifest", "style.css"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => { // 같은 주소를 쓰는 다른 앱의 저장분은 건드리지 않는다
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== VERSION).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(caches.open(VERSION)
    .then((cache) => cache.match(request.mode === "navigate" ? "./" : request, { ignoreSearch: true }))
    .then((saved) => saved ?? fetch(request)));
});
