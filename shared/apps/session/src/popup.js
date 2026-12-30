document.addEventListener("DOMContentLoaded", init);

// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store so get/set/remove keep working for this page's lifetime
// instead of throwing.
function browsezSessionArea() {
  try {
    return globalThis.chrome?.storage?.session || null;
  } catch {
    return null;
  }
}
function browsezSessionFallbackStore() {
  return (globalThis.__browsezSessionFallback ??= {});
}
async function browsezSessionGet(key) {
  const area = browsezSessionArea();
  if (area) return area.get(key);
  const store = browsezSessionFallbackStore();
  return Object.prototype.hasOwnProperty.call(store, key) ? { [key]: store[key] } : {};
}
async function browsezSessionSet(items) {
  const area = browsezSessionArea();
  if (area) return area.set(items);
  Object.assign(browsezSessionFallbackStore(), items);
}
async function browsezSessionRemove(keys) {
  const area = browsezSessionArea();
  if (area) return area.remove(keys);
  const store = browsezSessionFallbackStore();
  (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete store[key]);
}

async function init() {
  setStatus("Loading…");
  bindPopupEvents();
  bindAudioVolumeEvents();

  try {
    const [savedSync, savedSession] = await Promise.all([
      chrome.storage.local.get([
        PACS_TOUCH_SCROLL_SPEED_KEY,
        SYNC_KEYS.workerUrl,
        SYNC_KEYS.apiCode,
        SYNC_KEYS.profile,
        SYNC_KEYS.status,
        SYNC_KEYS.statusType,
        SYNC_KEYS.verifyStatus,
        SYNC_KEYS.verifyStatusType,
      ]),
      browsezSessionGet(SYNC_KEYS.apiCode),
      refreshData(),
      refreshAudioVolume(),
      refreshCryptoStatus(),
    ]);

    // The API code is kept in local storage; older builds kept it in
    // session storage only.
    let apiCode = savedSync[SYNC_KEYS.apiCode] || "";
    if (!apiCode && savedSession[SYNC_KEYS.apiCode]) {
      apiCode = savedSession[SYNC_KEYS.apiCode];
      await chrome.storage.local.set({ [SYNC_KEYS.apiCode]: apiCode });
      await browsezSessionRemove(SYNC_KEYS.apiCode);
    }

    const savedSpeed = Number(savedSync[PACS_TOUCH_SCROLL_SPEED_KEY]);
    pacsTouchScrollSpeed = [1, 2, 3, 4, 5, 6].includes(savedSpeed) ? savedSpeed : 1;

    syncWorkerUrl.value = savedSync[SYNC_KEYS.workerUrl] || DEFAULT_WORKER_URL;
    syncApiCode.value = apiCode;
    restoreSyncStatuses(savedSync);
    restoreActiveProfile(
      savedSync[SYNC_KEYS.profile] || (await send("getActiveProfileId")),
    );
    render();
    setStatus("");
    syncOnOpen();
  } catch (error) {
    setStatus(error.message, "error");
  }
}

// Picks up changes made on other devices; the popup is usable meanwhile.
async function syncOnOpen() {
  try {
    const result = await send("syncOnOpen");
    if (result?.state) {
      state = result.state;
      activeInfo.site = findActiveSite();
      render();
    }
    restoreSyncStatuses(
      await chrome.storage.local.get([SYNC_KEYS.status, SYNC_KEYS.statusType]),
    );
  } catch {
    // Auto-sync reports its own errors in the sync status.
  }
}

function bindPopupEvents() {
  addCurrent.addEventListener("click", addCurrentSite);
  toggleSettings.addEventListener("click", toggleSettingsView);
  addInput.addEventListener("click", () => addSite(siteInput.value));
  addActive.addEventListener("click", addActiveSite);
  siteInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      addSite(siteInput.value);
    }
  });

  syncWorkerUrl.addEventListener("input", saveSyncConfigDraft);
  syncApiCode.addEventListener("input", saveSyncConfigDraft);
  verifySyncBtn.addEventListener("click", testCloudflareConnection);
  syncPushBtn.addEventListener("click", triggerCloudflarePush);
  syncPullBtn.addEventListener("click", triggerCloudflarePull);
  syncRestoreA.addEventListener("click", () => restoreCloudBackup("a"));
  syncRestoreB.addEventListener("click", () => restoreCloudBackup("b"));
  restoreSwitchBackupBtn.addEventListener("click", restorePreviousLogin);
  savePassphraseBtn.addEventListener("click", () => saveSyncPassphrase("use"));
  rotatePassphraseBtn.addEventListener("click", () =>
    saveSyncPassphrase("reset"),
  );

  document.querySelectorAll('input[name="syncProfile"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (radio.checked) {
        switchActiveProfile(radio.value);
      }
    });
  });
}

async function refreshData() {
  [activeInfo, state] = await Promise.all([
    send("getActiveTabInfo"),
    send("getState"),
  ]);
}

function restoreActiveProfile(activeProfile) {
  const radios = document.querySelectorAll('input[name="syncProfile"]');
  radios.forEach((radio) => {
    if (radio.value === activeProfile) radio.checked = true;
  });
}
