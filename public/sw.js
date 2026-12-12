// Service Worker for Student Timetable & Academics App
// Handles mobile/tablet system notifications & notification shade actions

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Allow client pages to request displaying a rich notification via Service Worker
self.addEventListener('message', (event) => {
  const payload = event.data;
  if (!payload || payload.type !== 'SHOW_NOTIFICATION') return;

  const { title, body, tag, data, icon, badge, vibrate } = payload;
  event.waitUntil(
    self.registration.showNotification(title || 'Thông báo học tập', {
      body: body || '',
      icon: icon || '/icon-notification.svg',
      badge: badge || '/icon-notification.svg',
      tag: tag || 'school-alert',
      renotify: true,
      vibrate: Array.isArray(vibrate) ? vibrate : [200, 100, 200],
      data: data || { url: '/' },
    })
  );
});

// Handle clicking on notification in phone/tablet notification center
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const targetUrl = data.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({
            type: 'NOTIFICATION_CLICK',
            data,
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
