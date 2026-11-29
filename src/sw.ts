// Service worker: offline app shell (precache) plus push notifications.
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

// The DOM typings do not describe a worker scope, so describe just what is used here.
interface PushEv extends Event { data?: { json(): { title?: string; body?: string; tag?: string } } | null; waitUntil(p: Promise<unknown>): void }
interface ClickEv extends Event { notification: { close(): void }; waitUntil(p: Promise<unknown>): void }
interface Scope {
  __WB_MANIFEST: { url: string; revision: string | null }[];
  registration: { showNotification(t: string, o: Record<string, unknown>): Promise<void> };
  clients: { matchAll(o: object): Promise<{ focus(): Promise<unknown>; url: string }[]>; openWindow(u: string): Promise<unknown> };
  skipWaiting(): void;
  addEventListener(t: string, f: (e: never) => void): void;
}
const sw = self as unknown as Scope;

cleanupOutdatedCaches();
precacheAndRoute((self as unknown as Scope).__WB_MANIFEST); // must stay literally self.__WB_MANIFEST for the build to inject the file list
// Open the app offline from any address, but never swallow the guest page or the API.
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/g\//, /^\/api\//, /^\/ical\//] }));

sw.addEventListener('install', () => sw.skipWaiting());

sw.addEventListener('push', ((e: PushEv) => {
  let d: { title?: string; body?: string; tag?: string } = {};
  try { d = e.data?.json() ?? {}; } catch { /* plain-text payload: fall through to defaults */ }
  // Safari requires every push to show a notification, so always show one.
  e.waitUntil(sw.registration.showNotification(d.title || 'HotelPulse', { body: d.body || 'Something needs your attention.', tag: d.tag, icon: '/icon.svg', badge: '/icon.svg' }));
}) as (e: never) => void);

sw.addEventListener('notificationclick', ((e: ClickEv) => {
  e.notification.close();
  e.waitUntil(sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => (list.length ? list[0].focus() : sw.clients.openWindow('/'))));
}) as (e: never) => void);
