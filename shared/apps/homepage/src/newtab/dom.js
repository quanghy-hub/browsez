export function getDomRefs() {
  const radiosNamed = (name) =>
    Array.from(document.querySelectorAll(`input[name="${name}"]`));
  const getRadioVal = (name) =>
    radiosNamed(name).find((el) => /** @type {HTMLInputElement} */ (el).checked)?.value || '';
  const setRadioVal = (name, val) => {
    // Compare .value directly instead of interpolating it into a selector:
    // a profile id containing a quote would break (or escape) the selector.
    const el = radiosNamed(name).find((radio) => radio.value === val);
    if (el) el.checked = true;
  };
  const addRadioListener = (name, event, cb) => {
    document.querySelectorAll(`input[name="${name}"]`).forEach((el) => {
      el.addEventListener(event, cb);
    });
  };

  return {
    quickActions: document.getElementById('quick-actions'),
    quickActionStatus: document.getElementById('quick-action-status'),
    pinnedGrid: document.getElementById('pinned-grid'),
    groupTabs: document.getElementById('group-tabs'),
    selectedGrid: document.getElementById('selected-grid'),
    editModeBtn: document.getElementById('edit-mode-btn'),
    settingsBtn: document.getElementById('settings-btn'),
    modalOverlay: document.getElementById('modal-overlay'),
    modalTitle: document.getElementById('modal-title'),
    modalBodyLink: document.getElementById('modal-body-link'),
    modalBodyGroup: document.getElementById('modal-body-group'),
    inputUrl: document.getElementById('input-url'),
    inputName: document.getElementById('input-name'),
    inputGroup: document.getElementById('input-group'),
    faviconSourceOptions: document.getElementById('favicon-source-options'),
    faviconSourceInputs: Array.from(document.querySelectorAll('input[name="favicon-source"]')),
    faviconPreviewGoogle: document.getElementById('favicon-preview-google'),
    faviconPreviewChrome: document.getElementById('favicon-preview-chrome'),
    inputGroupName: document.getElementById('input-group-name'),
    modalPin: document.getElementById('modal-pin'),
    modalDelete: document.getElementById('modal-delete'),
    modalCancel: document.getElementById('modal-cancel'),
    modalSave: document.getElementById('modal-save'),
    settingsOverlay: document.getElementById('settings-overlay'),
    settingIconSize: document.getElementById('setting-icon-size'),
    settingIconSizeVal: document.getElementById('setting-icon-size-val'),
    cleanupFaviconsBtn: document.getElementById('cleanup-favicons'),
    grantFaviconPermsBtn: document.getElementById('grant-favicon-perms'),
    faviconPermHint: document.getElementById('favicon-perm-hint'),
    settingsClose: document.getElementById('settings-close'),
    syncWorkerUrlInput: document.getElementById('setting-sync-worker-url'),
    syncApiCodeInput: document.getElementById('setting-sync-api-code'),
    syncDelayInput: document.getElementById('setting-sync-delay'),
    syncProfileSelect: {
      get value() {
        return getRadioVal('sync-profile');
      },
      set value(val) {
        setRadioVal('sync-profile', val);
      },
      addEventListener(event, cb) {
        addRadioListener('sync-profile', event, cb);
      }
    },
    verifySyncBtn: document.getElementById('verify-sync'),
    syncVerifyStatus: document.getElementById('sync-verify-status'),
    syncPush: document.getElementById('sync-push'),
    syncRestoreA: document.getElementById('sync-restore-a'),
    syncRestoreB: document.getElementById('sync-restore-b'),
    syncStatus: document.getElementById('sync-status')
  };
}
