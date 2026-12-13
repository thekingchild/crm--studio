// Vite substitutes the release ID and the digest of the only offline resource.
const prefix = 'crm-studio-shell-';
const cacheName = prefix + '__RELEASE__';
const shell = '/assets/offline-__DIGEST__.html';

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const response = await fetch(shell, { credentials: 'omit', redirect: 'error', integrity: 'sha256-__INTEGRITY__' });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) throw new Error('Offline page unavailable');
      await (await caches.open(cacheName)).put(shell, response);
    })(),
  );
});

self.addEventListener('message', event => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter(key => key.startsWith(prefix) && key !== cacheName);
      await Promise.all(old.map(key => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || /^\/(api|mcp|health|assets)(\/|$)/.test(url.pathname)) return;
  event.respondWith(
    fetch(request, { cache: 'no-store' }).catch(
      async () => (await caches.match(shell, { cacheName })) ?? new Response('CRM Studio is offline', { status: 503 }),
    ),
  );
});

// Never trust a push payload or a notification destination. Recheck the actual
// subscription and current staff cookie on receipt and again at click time.
async function activeBinding() {
  if (Notification.permission !== 'granted') return null;
  const subscription = await self.registration.pushManager.getSubscription();
  if (!subscription) return null;
  const response = await fetch('/api/v1/auth/task-push', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  if (!response.ok) return null;
  const status = await response.json();
  if (!status.allowed || !status.publicKey || !status.binding) return null;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(subscription.endpoint));
  const hash = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
  return hash === status.endpointHash ? status.binding : null;
}

self.addEventListener('push', event => {
  event.waitUntil(
    (async () => {
      const binding = await activeBinding().catch(() => null);
      if (!binding) return;
      await self.registration.showNotification('CRM Studio', {
        body: self.navigator.language.startsWith('fr') ? 'Nouvelle activité' : 'New activity',
        tag: 'crm-task',
        icon: '/icon-192.png',
        data: binding,
      });
    })(),
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const binding = await activeBinding().catch(() => null);
      if (binding && binding === event.notification.data) await self.clients.openWindow('/my-tasks');
    })(),
  );
});
