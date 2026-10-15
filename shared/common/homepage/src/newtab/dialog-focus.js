const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

/**
 * Keeps keyboard focus inside an open dialog (Tab / Shift+Tab wrap around) and
 * returns focus to whatever opened it once it closes.
 */
export function createDialogFocus(overlay) {
  let returnTo = null;
  let active = false;

  function focusables() {
    return Array.from(overlay.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => !el.closest('.hidden') && el.getClientRects().length > 0
    );
  }

  function onKeydown(event) {
    if (event.key !== 'Tab') return;
    const items = focusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;

    if (!overlay.contains(current)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && current === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return {
    activate() {
      if (active) return;
      active = true;
      returnTo = document.activeElement;
      document.addEventListener('keydown', onKeydown, true);
    },
    release() {
      if (!active) return;
      active = false;
      document.removeEventListener('keydown', onKeydown, true);
      const target = returnTo;
      returnTo = null;
      if (target?.isConnected && typeof target.focus === 'function') target.focus();
    }
  };
}
