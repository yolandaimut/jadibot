// service worker penerima notifikasi web push latar belakang xu core
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Xu Core',
    body: 'Ada pemberitahuan baru dari dashboard Xu Core.',
    tag: 'xucore_default',
    url: '/dashboard'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...(parsed || {}) };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      renotify: true,
      vibrate: [180, 90, 180],
      data: { url: payload.url || '/dashboard' }
    })
  );
});

// membuka atau memfokuskan tab dashboard saat notifikasi diketuk
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/dashboard';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes(targetUrl) && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});
