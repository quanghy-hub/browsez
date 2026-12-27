/**
 * Marks the page with the platform it runs on (`is-firefox`, `is-android`) so the
 * shared CSS and scripts can carry the few platform differences instead of
 * per-platform copies of whole files. Classic script, loaded before the modules.
 */
(() => {
  'use strict';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isFirefox =
    (typeof browser !== 'undefined' && typeof browser.runtime?.getBrowserInfo === 'function') ||
    /\b(?:Firefox|FxiOS)\//.test(ua);
  const isAndroid =
    /Android/i.test(ua) ||
    (typeof navigator !== 'undefined' && navigator.userAgentData?.platform === 'Android');
  const isTouch =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const root = document.documentElement;
  root.classList.toggle('is-firefox', isFirefox);
  root.classList.toggle('is-android', isAndroid);
  root.classList.toggle('is-touch', isTouch);
})();
