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
  const permissionsApi = () => (globalThis.browser || globalThis.chrome)?.permissions;

  function showFaviconPermissionPrompt(visible) {
    grantFaviconPermsBtn?.classList.toggle('hidden', !visible);
    faviconPermHint?.classList.toggle('hidden', !visible);
  }

  function checkFaviconPermissions() {
    const api = permissionsApi();
    if (!isFirefox() || !grantFaviconPermsBtn || !api?.contains) return;
    const fail = (err) => {
      console.warn('Failed to check favicon permissions.', err);
      showFaviconPermissionPrompt(true);
    };
    try {
      Promise.resolve(api.contains({ origins: FAVICON_ORIGINS }))
        .then((granted) => showFaviconPermissionPrompt(!granted))
        .catch(fail);
    } catch (err) {
      fail(err);
    }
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
  const cleanupOriginalTitle = cleanupFaviconsBtn.title;
  cleanupFaviconsBtn.addEventListener('click', async () => {
    let cleared = false;
    try {
      cleared = (await clearFaviconCache()) !== false;
    } catch (err) {
      console.warn('Failed to clear favicon cache.', err);
    }
    render();
    cleanupFaviconsBtn.title = cleared ? 'Favicon cache cleared' : 'Could not clear favicon cache';
    clearTimeout(cleanupResetTimer);
    cleanupResetTimer = setTimeout(() => {
      cleanupFaviconsBtn.title = cleanupOriginalTitle;
    }, 1500);
  });

  grantFaviconPermsBtn?.addEventListener('click', () => {
    const api = permissionsApi();
    if (!api?.request) return;
    const fail = (err) => {
      console.warn('Failed to request favicon permissions.', err);
      showFaviconPermissionPrompt(true);
    };
    // Must run straight from the click (user gesture) for Firefox to show the prompt.
    try {
      return Promise.resolve(api.request({ origins: FAVICON_ORIGINS }))
        .then(async (granted) => {
          if (!granted) return;
          showFaviconPermissionPrompt(false);
          try {
            await clearFaviconCache();
          } catch (err) {
            console.warn('Failed to clear favicon cache.', err);
          }
          render();
        })
        .catch(fail);
    } catch (err) {
      fail(err);
    }
  });

  return { close, isOpen, refreshControls };
}
