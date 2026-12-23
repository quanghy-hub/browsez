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

  function isTopmostDialog() {
    if (typeof document.querySelectorAll !== 'function') return true;
    const open = document.querySelectorAll('.modal-overlay:not(.hidden)');
    if (!open.length) return true;
    // Modal editor always takes precedence over settings overlay when both are open.
    if (overlay.id === 'settings-overlay') {
      const modal = document.getElementById('modal-overlay');
      if (modal && !modal.classList.contains('hidden')) return false;
    }
    return true;
  }

  function onKeydown(event) {
    if (event.key !== 'Tab' || !isTopmostDialog()) return;
    const items = focusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;

    if (!items.includes(current)) {
      // Focus sits on the dialog container itself (tabindex="-1") or outside
      // it: Tab enters the dialog at the first control, Shift+Tab at the last
      // one, so one Shift+Tab can never land on the button behind the overlay.
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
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
    /** Focuses the first real control of the dialog, never the dialog box itself. */
    focusFirst() {
      focusables()[0]?.focus();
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
