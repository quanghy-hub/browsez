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
    stack.splice(idx, 1);
    skippedPopstates += 1;
    history.back();
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('popstate', () => {
      if (skippedPopstates > 0) {
        skippedPopstates -= 1;
        return;
      }
      const kind = stack.pop();
      if (kind === 'modal') onCloseModal();
      else if (kind === 'settings') onCloseSettings();
      else if (kind === 'editMode') onExitEditMode();
    });
  }

  return { pop, push };
}
