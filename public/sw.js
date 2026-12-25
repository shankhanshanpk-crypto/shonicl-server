const CACHE = 'shonicl-v1';
self.addEventListener('install', (e) => {
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(clients.claim());
});
self.addEventListener('fetch', () => {
  // Pass-through for live realtime messaging
});
