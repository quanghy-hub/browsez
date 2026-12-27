/**
 * Tracks Android system Back history entries for open overlays (modal,
 * settings, edit mode) so Back closes the topmost overlay instead of exiting
 * the new tab page. Desktop browsers keep their normal Back behaviour.
 */
export function createBackHistory({ enabled, onCloseModal, onCloseSettings, onExitEditMode }) {
  const stack = [];
  let skippedPopstates = 0;

  function push(kind) {
    if (!enabled || stack.includes(kind)) return;
    try {
      history.pushState({ browsezView: kind }, '');
      stack.push(kind);
    } catch (_) {
      // Not fatal: the overlay still works, Back just will not close it.
    }
  }

  function pop(kind) {
    const idx = stack.lastIndexOf(kind);
    if (idx < 0) return;
    const isTop = idx === stack.length - 1;
    stack.splice(idx, 1);
    // Only the top entry owns the current history entry: consuming history
    // for a buried entry would pop the overlay above it instead. A buried
    // entry is just forgotten here; its stale history entry is skipped when
    // the popstate for it lands (see the handler below).
    if (!isTop) return;
    skippedPopstates += 1;
    history.back();
  }

  function closeKind(kind) {
    if (kind === 'modal') onCloseModal();
    else if (kind === 'settings') onCloseSettings();
    else if (kind === 'editMode') onExitEditMode();
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('popstate', (event) => {
      if (skippedPopstates > 0) {
        skippedPopstates -= 1;
        return;
      }
      // event.state is the entry we landed ON. When it names a view that is
      // still on the stack, everything above it was closed by this Back;
      // truncate those stale entries so the stack matches the browser.
      const view = event?.state?.browsezView;
      if (typeof view === 'string') {
        const idx = stack.lastIndexOf(view);
        if (idx >= 0) {
          if (idx === stack.length - 1) return; // landed on the top entry itself
          const closed = stack.splice(idx + 1);
          closeKind(closed[closed.length - 1]);
          return;
        }
        // view is not on the stack: a stale entry left behind by a non-top
        // pop(). The Back still meant to close the top overlay — fall through.
      }
      const kind = stack.pop();
      if (kind) closeKind(kind);
    });
  }

  return { pop, push };
}
