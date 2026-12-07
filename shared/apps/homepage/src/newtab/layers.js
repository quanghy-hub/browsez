/**
 * Escape closes exactly one layer: the topmost open one.
 *
 * The modal is the transient dialog, then the Settings panel, then edit mode
 * (a page state, the bottom layer). Without this, one Escape while editing with
 * Settings open also dropped the user out of edit mode.
 *
 * @returns {'modal'|'settings'|'edit-mode'|null} the layer that was closed.
 */
export function closeTopmostLayer({
  isModalOpen,
  isSettingsOpen,
  isEditMode,
  closeModal,
  closeSettings,
  exitEditMode
}) {
  if (isModalOpen()) {
    closeModal();
    return 'modal';
  }
  if (isSettingsOpen()) {
    closeSettings();
    return 'settings';
  }
  if (isEditMode()) {
    exitEditMode();
    return 'edit-mode';
  }
  return null;
}
