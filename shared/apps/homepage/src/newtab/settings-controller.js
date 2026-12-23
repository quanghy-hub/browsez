import { createDialogFocus } from './dialog-focus.js';
import { isFirefox } from './platform.js';

// Firefox grants host permissions only on request; without them it cannot read favicon bytes to
// cache them offline. Chromium grants them at install, so the button never shows there.
const FAVICON_ORIGINS = [
  'https://www.google.com/*',
  'https://*.gstatic.com/*',
  'https://icon.horse/*'
];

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
    faviconPermHint,
    grantFaviconPermsBtn,
    settingIconSize,
    settingIconSizeVal,
    settingsBtn,
    settingsClose,
    settingsOverlay
  } = dom;

  function clampIconSize(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return 56;
    return Math.min(80, Math.max(32, parsed));
  }

  function refreshControls() {
    const settings = getSettings();
    const size = clampIconSize(settings.iconSize);
    settingIconSize.value = size;
    settingIconSizeVal.textContent = size + 'px';
  }

  const dialogFocus = createDialogFocus(settingsOverlay);
  const permissionsApi = () => (typeof browser !== 'undefined' ? browser : chrome)?.permissions;

  function showFaviconPermissionPrompt(visible) {
    grantFaviconPermsBtn?.classList.toggle('hidden', !visible);
    faviconPermHint?.classList.toggle('hidden', !visible);
  }

  function checkFaviconPermissions() {
    const api = permissionsApi();
    if (!isFirefox() || !grantFaviconPermsBtn || !api?.contains) return;
    Promise.resolve(api.contains({ origins: FAVICON_ORIGINS }))
      .then((granted) => showFaviconPermissionPrompt(!granted))
      .catch(() => {});
  }

  function isOpen() {
    return !settingsOverlay.classList.contains('hidden');
  }

  function open() {
    dialogFocus.activate();
    settingsOverlay.classList.remove('hidden');
    // Focus the first control, not the dialog box: a focused container is not a
    // tab stop, so Shift+Tab from it used to land on the gear behind the overlay.
    dialogFocus.focusFirst();
    refreshControls();
    loadSyncCredentials();
    checkFaviconPermissions();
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

  // The slider fires `input` on every pixel of the drag: preview the size live but only write
  // once the value is committed (release / keyboard step), instead of rewriting the whole blob
  // on each event (which also wakes every other tab through storage.onChanged).
  settingIconSize.addEventListener('input', () => {
    const value = clampIconSize(settingIconSize.value);
    settingIconSizeVal.textContent = value + 'px';
    getSettings().iconSize = value;
    applySettings();
  });

  settingIconSize.addEventListener('change', () => {
    const value = clampIconSize(settingIconSize.value);
    settingIconSize.value = value;
    settingIconSizeVal.textContent = value + 'px';
    getSettings().iconSize = value;
    applySettings();
    saveData();
  });

  let cleanupResetTimer = null;
  cleanupFaviconsBtn.addEventListener('click', () => {
    clearFaviconCache();
    render();
    const originalTitle = cleanupFaviconsBtn.title;
    cleanupFaviconsBtn.title = 'Favicon cache cleared';
    clearTimeout(cleanupResetTimer);
    cleanupResetTimer = setTimeout(() => {
      cleanupFaviconsBtn.title = originalTitle;
    }, 1500);
  });

  grantFaviconPermsBtn?.addEventListener('click', () => {
    const api = permissionsApi();
    if (!api?.request) return;
    // Must run straight from the click (user gesture) for Firefox to show the prompt.
    Promise.resolve(api.request({ origins: FAVICON_ORIGINS }))
      .then((granted) => {
        if (!granted) return;
        showFaviconPermissionPrompt(false);
        clearFaviconCache();
        render();
      })
      .catch(() => {});
  });

  return { close, isOpen, refreshControls };
}
