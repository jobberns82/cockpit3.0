// Service worker: toont de meldingen van Cockpit en opent het juiste onderdeel. Er wordt niets in de cache bewaard.
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { tekst: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titel || 'Cockpit', { body: d.tekst || '', tag: d.tag || 'cockpit', renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (l) => {
    for (const c of l) if ('focus' in c) { await c.focus(); if ('navigate' in c) return c.navigate(url).catch(() => self.clients.openWindow(url)); return; }
    return self.clients.openWindow(url);
  }));
});
