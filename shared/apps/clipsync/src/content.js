'use strict';
/*
 * ClipSync content script: watches copy/cut events and forwards the copied
 * text to the background history. Password-field selections are never sent.
 */
(() => {
  const MAX_CHARS = 10240;

  function onCopy() {
    const ae = document.activeElement;
    if (ae && ae.type === 'password') return;
    const sel = window.getSelection ? String(window.getSelection()) : '';
    if (!sel.trim() || sel.length > MAX_CHARS) return;
    try {
      const pending = chrome.runtime.sendMessage({
        type: 'clip-capture',
        text: sel,
        sourceUrl: location.href,
      });
      if (pending && typeof pending.catch === 'function') {
        pending.catch(() => {});
      }
    } catch (_e) {
      /* Extension context invalidated (reloaded); ignore. */
    }
  }

  document.addEventListener('copy', onCopy);
  document.addEventListener('cut', onCopy);
})();
