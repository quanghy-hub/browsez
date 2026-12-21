/**
 * Tracks Android system Back history entries for open overlays (modal,
 * settings, edit mode) so Back closes the topmost overlay instead of exiting
 * the new tab page. Desktop browsers keep their normal Back behaviour.
 */
export function createBackHistory({ enabled, onCloseModal, onCloseSettings, onExitEditMode }) {
  const backEntries = { modal: false, settings: false, editMode: false };
  let skippedPopstates = 0;

  function push(kind) {
    if (!enabled || backEntries[kind]) return;
    try {
      history.pushState({ browsezView: kind }, '');
      backEntries[kind] = true;
    } catch (_) {
      // Not fatal: the overlay still works, Back just will not close it.
    }
  }

  function pop(kind) {
    if (!backEntries[kind]) return;
    backEntries[kind] = false;
    skippedPopstates += 1;
    history.back();
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('popstate', () => {
      if (skippedPopstates > 0) {
        skippedPopstates -= 1;
        return;
      }
      if (backEntries.modal) {
        backEntries.modal = false;
        onCloseModal();
      } else if (backEntries.settings) {
        backEntries.settings = false;
        onCloseSettings();
      } else if (backEntries.editMode) {
        backEntries.editMode = false;
        onExitEditMode();
      }
    });
  }

  return { pop, push };
}
