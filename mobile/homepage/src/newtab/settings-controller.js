import { createDialogFocus } from './dialog-focus.js';

export function createSettingsController({
  applySettings,
  clearFaviconCache,
  dom,
  getSettings,
  loadSyncCredentials,
  onClose,
  render,
  saveData
}) {
  const {
    cleanupFaviconsBtn,
    settingIconSize,
    settingIconSizeVal,
    settingsBtn,
    settingsClose,
    settingsOverlay
  } = dom;

  function refreshControls() {
    const settings = getSettings();
    settingIconSize.value = settings.iconSize;
    settingIconSizeVal.textContent = settings.iconSize + 'px';
  }

  const dialogFocus = createDialogFocus(settingsOverlay);

  function isOpen() {
    return !settingsOverlay.classList.contains('hidden');
  }

  function open() {
    dialogFocus.activate();
    settingsOverlay.classList.remove('hidden');
    settingsOverlay.querySelector('[role="dialog"]')?.focus();
    refreshControls();
    loadSyncCredentials();
  }

  function close() {
    if (!isOpen()) return;
    settingsOverlay.classList.add('hidden');
    dialogFocus.release();
    onClose?.();
  }

  settingsBtn.addEventListener('click', open);
  settingsClose.addEventListener('click', close);
  settingsOverlay.addEventListener('click', (event) => {
    if (event.target === settingsOverlay) close();
  });

  settingIconSize.addEventListener('input', () => {
    const value = Number.parseInt(settingIconSize.value, 10);
    settingIconSizeVal.textContent = value + 'px';
    getSettings().iconSize = value;
    saveData();
    applySettings();
  });

  cleanupFaviconsBtn.addEventListener('click', () => {
    clearFaviconCache();
    render();
  });

  return { close, isOpen, refreshControls };
}
