const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

// Real stack of dialogs (in activation order) currently trapping Tab. Only
// the last entry is topmost; entries are pushed on activate() and removed on
// release(), so a settings panel underneath a modal stops trapping while the
// modal is open and resumes afterwards.
const dialogStack = [];

function safeClosest(el, selector) {
  try {
    return el?.closest?.(selector) ?? null;
  } catch {
    return null;
  }
}

function hasAttr(el, name) {
  try {
    return el?.getAttribute?.(name) ?? el?.[name] ?? null;
  } catch {
    return null;
  }
}

function isVisibilityHidden(el) {
  try {
    const inline = el?.style?.visibility;
    if (inline === 'hidden' || inline === 'collapse') return true;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      if (style?.visibility === 'hidden' || style?.visibility === 'collapse') return true;
      if (style?.display === 'none') return true;
    }
  } catch {
    // Non-element mocks have no computed style; other checks still apply.
  }
  return false;
}

function isAriaHidden(el) {
  if (hasAttr(el, 'aria-hidden') === 'true' || el?.ariaHidden === true) return true;
  return !!safeClosest(el, '[aria-hidden="true"]');
}

function contains(container, el) {
  try {
    return typeof container?.contains === 'function' ? !!container.contains(el) : null;
  } catch {
    return null;
  }
}

function isBody(el) {
  if (!el) return true;
  try {
    if (typeof document !== 'undefined' && (el === document.body || el === document.documentElement))
      return true;
  } catch {
    // fall through to tag check
  }
  const tag = el?.tagName;
  return tag === 'BODY' || tag === 'HTML';
}

function visibleDialogsFromDom() {
  try {
    if (typeof document.querySelectorAll !== 'function') return [];
    return Array.from(document.querySelectorAll('.modal-overlay:not(.hidden)'));
  } catch {
    return [];
  }
}

/**
 * Keeps keyboard focus inside an open dialog (Tab / Shift+Tab wrap around) and
 * returns focus to whatever opened it once it closes.
 */
export function createDialogFocus(overlay) {
  let returnTo = null;
  let active = false;

  function focusables() {
    let items;
    try {
      items = Array.from(overlay.querySelectorAll(FOCUSABLE_SELECTOR));
    } catch {
      return [];
    }
    return items.filter((el) => {
      if (!el || safeClosest(el, '.hidden') || isAriaHidden(el) || isVisibilityHidden(el))
        return false;
      try {
        if (typeof el.getClientRects === 'function' && !el.getClientRects().length) return false;
      } catch {
        return false;
      }
      return true;
    });
  }

  function isInsideThisDialog(el) {
    if (!el) return false;
    if (el === overlay) return true;
    if (focusables().includes(el)) return true;
    if (contains(overlay, el) === true) return true;
    const owner = safeClosest(el, '.modal-overlay');
    if (owner && (owner === overlay || contains(overlay, owner) === true)) return true;
    return false;
  }

  function isInsideOtherOpenDialog(el) {
    if (!el) return false;
    for (const entry of dialogStack) {
      const other = entry.overlay;
      if (other === overlay) continue;
      if (el === other || contains(other, el) === true) return true;
      const owner = safeClosest(el, '.modal-overlay');
      if (owner && (owner === other || contains(other, owner) === true)) return true;
    }
    if (dialogStack.length) return false;
    // No stack entries (DOM-only activation path): fall back to the document.
    for (const other of visibleDialogsFromDom()) {
      if (other === overlay) continue;
      if (el === other || contains(other, el) === true) return true;
      const owner = safeClosest(el, '.modal-overlay');
      if (owner && owner !== overlay) return true;
    }
    return false;
  }

  function isTopmostDialog() {
    if (dialogStack.length) {
      return dialogStack[dialogStack.length - 1].overlay === overlay;
    }
    const open = visibleDialogsFromDom();
    if (!open.length) return true;
    if (!open.includes(overlay)) return open[open.length - 1] === overlay;
    return open[open.length - 1] === overlay;
  }

  function onKeydown(event) {
    if (event.key !== 'Tab' || !isTopmostDialog()) return;
    const items = focusables();
    if (!items.length) {
      // Zero focusables: trap Tab on the dialog container itself instead of
      // letting focus escape to the page behind the overlay.
      event.preventDefault();
      try {
        if (!hasAttr(overlay, 'tabindex') && typeof overlay.setAttribute === 'function') {
          overlay.setAttribute('tabindex', '-1');
        }
        overlay.focus?.();
      } catch {
        // Container vanished; preventing default still keeps focus put.
      }
      return;
    }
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

  function rememberReturnTo() {
    const current = (() => {
      try {
        return document.activeElement;
      } catch {
        return null;
      }
    })();
    // Never remember an element already inside this dialog: restoring to
    // it on close would chase a disappearing element. An element inside
    // another (underlying) dialog is a valid target: closing this dialog
    // should hand focus back to the dialog underneath.
    if (current && !isInsideThisDialog(current)) returnTo = current;
  }

  return {
    activate() {
      const wasActive = active;
      // Re-activating (re-opening without an intervening release, or a second
      // open while already active) refreshes the return target and moves
      // this dialog to the top of the stack.
      rememberReturnTo();
      const existing = dialogStack.findIndex((entry) => entry.overlay === overlay);
      if (existing !== -1) dialogStack.splice(existing, 1);
      dialogStack.push({ overlay });
      if (wasActive) return;
      active = true;
      document.addEventListener('keydown', onKeydown, true);
    },
    /** Focuses the first real control of the dialog, never the dialog box itself. */
    focusFirst() {
      try {
        focusables()[0]?.focus();
      } catch {
        // Dialog may already be gone.
      }
    },
    release() {
      if (!active) return;
      active = false;
      document.removeEventListener('keydown', onKeydown, true);
      const idx = dialogStack.findIndex((entry) => entry.overlay === overlay);
      if (idx !== -1) dialogStack.splice(idx, 1);
      const target = returnTo;
      returnTo = null;
      if (!target?.isConnected || typeof target.focus !== 'function') {
        // Mocks (and detached-but-focusable fakes) expose no isConnected;
        // only honour the restore when the target can actually be focused.
        if (!target || typeof target.focus !== 'function') return;
        if (target.isConnected === false) return;
      }
      let current;
      try {
        current = document.activeElement;
      } catch {
        current = null;
      }
      if (current && current !== target) {
        // Focus already moved: into another open dialog, or to an unrelated
        // element. Restoring would steal it back, so leave it alone. When
        // the overlay offers no containment information (test doubles), only
        // the positive other-dialog signal blocks the restore.
        if (isInsideOtherOpenDialog(current)) return;
        const containerKnows = typeof overlay?.contains === 'function';
        if (containerKnows && !isInsideThisDialog(current) && !isBody(current)) return;
        if (!containerKnows && safeClosest(current, '.modal-overlay') && !isInsideThisDialog(current))
          return;
      }
      try {
        target.focus();
      } catch {
        // Target vanished between the check and the call.
      }
    },
    isTopmostDialog
  };
}
