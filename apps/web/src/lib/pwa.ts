/**
 * Installable app (FC-P9-004 §4, D134): registers /sw.js in production builds on
 * secure origins (https, or localhost). The service worker caches the app's own
 * files only, never API responses, so no customer data is stored on the device.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined); });
}
