// chrome.storage.session may be absent on some Android forks; fall back to
// an in-memory store (identical helpers also live in popup.js for the popup
// bundle — duplicate function declarations are harmless here).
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

async function executeAction(actionFn, successMessageFactory) {
  try {
    setBusy(true);
    setStatus("");
    const result = await actionFn();

    if (result && result.state) {
      state = result.state;
    }
    if (result && "switchBackup" in result) {
      activeInfo.switchBackup = result.switchBackup;
    }
    activeInfo.site = findActiveSite();
    render();

    if (successMessageFactory) {
      const { message, undo } =
        typeof successMessageFactory === "function"
          ? successMessageFactory(result)
          : { message: successMessageFactory };
      setStatus(message, "ok", undo);
    }
  } catch (error) {
    setStatus(error.message, "error");
    render();
  } finally {
    setBusy(false);
  }
}

async function executeSyncAction(
  actionFn,
  statusFn,
  pendingMsg,
  successMsgFactory,
  errorPrefix = "✗ Error: ",
) {
  try {
    setBusy(true);
    statusFn(pendingMsg);

    const result = await actionFn();

    if (result && result.state) {
      state = result.state;
      activeInfo.site = findActiveSite();
      render();
    }

    if (successMsgFactory) {
      statusFn(successMsgFactory(result), "ok");
    }
  } catch (error) {
    statusFn(errorPrefix + error.message, "err");
  } finally {
    setBusy(false);
  }
}

async function addCurrentSite() {
  await executeAction(
    async () => {
      await ensureSitePermission(activeInfo.normalized.href);
      return await send("addSite", { input: activeInfo.normalized.href });
    },
    (result) => ({
      message: result.added ? "Site added." : "Site already exists.",
    }),
  );
}

async function addSite(input) {
  await executeAction(
    async () => {
      await ensureSitePermission(input);
      const result = await send("addSite", { input });
      siteInput.value = "";
      return result;
    },
    (result) => ({
      message: result.added ? "Site added." : "Site already exists.",
    }),
  );
}

async function addActiveSite() {
  await executeAction(
    async () => {
      if (!activeInfo.normalized) {
        throw new Error("Active tab is not an http or https page.");
      }
      await ensureSitePermission(activeInfo.normalized.href);
      return await send("addSite", { input: activeInfo.normalized.href });
    },
    (result) => ({
      message: result.added
        ? "Active site added."
        : "Active site already exists.",
    }),
  );
}

async function runSessionAction(type, slot, targetMode = "normal") {
  const site = activeInfo.site;
  // Saving over a slot replaces what it held; keep a copy for Undo.
  const previous =
    type === "saveSession" && sessionHasData(site.sessions[slot])
      ? {
          siteId: site.id,
          slot,
          session: cloneData(site.sessions[slot]),
          activeSlot: site.activeSlot,
        }
      : null;
  await executeAction(
    async () => {
      // Sites added before parent-domain cookies were captured lack that
      // permission; ask once more while the click still counts as a gesture.
      await ensureSitePermission(site.host, { optional: true });
      return await send(type, { siteId: site.id, slot, targetMode });
    },
    (result) => {
      if (type === "saveSession") {
        return {
          message: `Saved ${formatSavedCounts(result.saved)}.`,
          undo: previous
            ? { label: "Undo", handler: () => undoSaveSession(previous) }
            : null,
        };
      }
      const action =
        result.mode === "current"
          ? "Switched current tab"
          : `Opened ${result.mode}`;
      return {
        message: `${action} with ${result.restored} cookies, ${result.restoredStorage.localStorage} local, ${result.restoredStorage.sessionStorage} session.`,
        undo: result.switchBackup
          ? { label: "Undo", handler: restorePreviousLogin }
          : null,
      };
    },
  );
}

async function undoSaveSession(previous) {
  await executeAction(
    async () => ({ state: await send("replaceSession", previous) }),
    "Previous session data restored.",
  );
}

async function restorePreviousLogin() {
  await executeAction(
    () => send("restoreSwitchBackup", { siteId: activeInfo.site.id }),
    (result) => ({
      message: `Restored the login from before the switch (${result.restored} cookies).`,
    }),
  );
}

function startRenamingSession(slot) {
  renamingSlot = slot;
  render();
  const input = document.querySelector(".session-name-input");
  input?.focus();
  input?.select();
}

function cancelRenamingSession() {
  renamingSlot = null;
  render();
}

async function saveRenamedSession(siteId, slot, name) {
  renamingSlot = null;
  await renameSession(siteId, slot, name);
}

// Removing a site deletes every session saved for it, so a site with saved
// sessions needs a second click on the same button; Undo follows either way.
const REMOVE_CONFIRM_MS = 4000;
var armedRemove = null;

async function removeSite(siteId, button) {
  const index = state.sites.findIndex((item) => item.id === siteId);
  const site = state.sites[index];
  const saved = site ? site.sessions.filter(sessionHasData).length : 0;
  if (saved > 0 && button && armedRemove?.siteId !== siteId) {
    armRemoveSite(siteId, button, saved);
    return;
  }
  disarmRemoveSite();
  const undo = site ? { site: cloneData(site), index } : null;
  await executeAction(
    async () => ({ state: await send("removeSite", { siteId }) }),
    () => ({
      message: `Removed ${site?.host || "site"}.`,
      undo: undo
        ? { label: "Undo", handler: () => undoRemoveSite(undo) }
        : null,
    }),
  );
}

function armRemoveSite(siteId, button, saved) {
  disarmRemoveSite();
  button.textContent = `Delete ${saved} saved session${saved === 1 ? "" : "s"}?`;
  armedRemove = {
    siteId,
    button,
    timer: setTimeout(disarmRemoveSite, REMOVE_CONFIRM_MS),
  };
}

function disarmRemoveSite() {
  if (!armedRemove) {
    return;
  }
  clearTimeout(armedRemove.timer);
  armedRemove.button.textContent = "Remove";
  armedRemove = null;
}

async function undoRemoveSite(undo) {
  await executeAction(
    async () => ({ state: await send("restoreSite", undo) }),
    "Site restored.",
  );
}

async function addSession(siteId) {
  await executeAction(
    async () => ({ state: await send("addSession", { siteId }) }),
    "Session slot added.",
  );
}

async function renameSession(siteId, slot, name) {
  await executeAction(
    async () => ({
      state: await send("renameSession", { siteId, slot, name }),
    }),
    "Session name saved.",
  );
}

async function setPacsViewerTabsEnabled(siteId, enabled) {
  await executeAction(
    async () => ({
      state: await send("setPacsViewerTabsEnabled", { siteId, enabled }),
    }),
    () => ({
      message: enabled
        ? "PACS viewer tabs enabled for this site."
        : "PACS viewer tabs disabled for this site.",
    }),
  );
}

async function setPacsTouchScrollSpeed(speed) {
  const next = Number(speed);
  pacsTouchScrollSpeed = [1, 2, 3, 4, 5, 6].includes(next) ? next : 1;
  await chrome.storage.local.set({
    [PACS_TOUCH_SCROLL_SPEED_KEY]: pacsTouchScrollSpeed,
  });
  try {
    await send("setPacsTouchScrollSpeed", { speed: pacsTouchScrollSpeed });
    setStatus(`PACS touch scroll speed: ${pacsTouchScrollSpeed}x.`);
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function removeSession(siteId, slot) {
  const site = state.sites.find((item) => item.id === siteId);
  const session = site?.sessions?.[slot];
  const undo = session
    ? { siteId, slot, session: cloneData(session), activeSlot: site.activeSlot }
    : null;

  await executeAction(
    async () => ({ state: await send("removeSession", { siteId, slot }) }),
    () => ({
      message: "Session deleted.",
      undo: undo
        ? { label: "Undo", handler: () => undoRemoveSession(undo) }
        : null,
    }),
  );
}

async function undoRemoveSession(undo) {
  await executeAction(
    async () => ({ state: await send("restoreSession", undo) }),
    "Session restored.",
  );
}

async function switchActiveProfile(nextProfileId) {
  await executeAction(
    async () => ({
      state: await send("switchProfile", { profileId: nextProfileId }),
    }),
    () => ({ message: `Switched to profile: ${nextProfileId}` }),
  );
}

async function testCloudflareConnection() {
  await executeSyncAction(
    async () => {
      const workerUrl = syncWorkerUrl.value.trim();
      const apiCode = syncApiCode.value.trim();
      return await send("cloudflareVerify", { workerUrl, apiCode });
    },
    setSyncVerifyStatus,
    "Testing connection...",
    (result) => {
      const prefix =
        result.action === "pulled"
          ? "Pulled cloud profile"
          : "Connected to Worker successfully";
      return "✓ " + prefix + " · " + syncStatusSuffix(result.revision);
    },
    "✗ Connection failed · ",
  );
}

async function triggerCloudflarePush() {
  await executeSyncAction(
    () => runCloudflarePush(),
    setSyncStatus,
    "Pushing to cloud...",
    (result) => "✓ Pushed successfully · " + syncStatusSuffix(result.revision),
  );
}

// Mirrors the pull flow: the background refuses to overwrite a newer cloud
// profile without an explicit confirmation, so the first push may come back
// with a NEEDS_CONFIRMATION marker.
async function runCloudflarePush(force = false) {
  const workerUrl = syncWorkerUrl.value.trim();
  const apiCode = syncApiCode.value.trim();
  try {
    return await send("cloudflarePush", { workerUrl, apiCode, force });
  } catch (error) {
    const message = String(error.message || "");
    if (force || !message.startsWith("NEEDS_CONFIRMATION:")) {
      throw error;
    }
    const explanation = message.slice("NEEDS_CONFIRMATION:".length);
    if (
      !window.confirm(
        "Replace the cloud profile with this device's data?\n\n" + explanation,
      )
    ) {
      throw new Error("Push cancelled.");
    }
    return runCloudflarePush(true);
  }
}

async function triggerCloudflarePull() {
  await executeSyncAction(
    () => runCloudflarePull(),
    setSyncStatus,
    "Pulling from cloud...",
    (result) => "✓ Pulled successfully · " + syncStatusSuffix(result.revision),
  );
}

// The background refuses to overwrite local session data without an
// explicit confirmation, so the first pull attempt may come back with a
// NEEDS_CONFIRMATION marker. Ask the user and retry with force=true.
async function runCloudflarePull(force = false) {
  const workerUrl = syncWorkerUrl.value.trim();
  const apiCode = syncApiCode.value.trim();
  try {
    return await send("cloudflarePull", { workerUrl, apiCode, force });
  } catch (error) {
    const message = String(error.message || "");
    if (force || !message.startsWith("NEEDS_CONFIRMATION:")) {
      throw error;
    }
    const explanation = message.slice("NEEDS_CONFIRMATION:".length);
    if (
      !window.confirm(
        "Replace this device's profile with the cloud copy?\n\n" + explanation,
      )
    ) {
      throw new Error("Pull cancelled.");
    }
    return runCloudflarePull(true);
  }
}

// Restore from a Worker backup takes two clicks: the first one only shows
// what the backup holds and turns the button into "Confirm".
const RESTORE_CONFIRM_MS = 8000;
var armedRestore = null;

async function restoreCloudBackup(slot) {
  const confirm = armedRestore?.slot === slot;
  disarmRestore();
  const label = slot.toUpperCase();
  await executeSyncAction(
    () =>
      send("cloudflareRestoreBackup", {
        workerUrl: syncWorkerUrl.value.trim(),
        apiCode: syncApiCode.value.trim(),
        slot,
        confirm,
      }),
    setSyncStatus,
    confirm ? `Restoring backup ${label}...` : `Reading backup ${label}...`,
    (result) => {
      const summary = result.summary;
      const when = summary.savedAt ? formatDate(summary.savedAt) : "an unknown date";
      if (result.restored) {
        return `✓ Restored backup ${label} from ${when}.`;
      }
      armRestore(slot);
      return `Backup ${label} (${summary.profileId}) is from ${when}: ${summary.sites} site(s), ${summary.sessions} saved session(s). Click Confirm ${label} to replace this profile with it.`;
    },
  );
}

function armRestore(slot) {
  const button = slot === "a" ? syncRestoreA : syncRestoreB;
  button.textContent = `Confirm ${slot.toUpperCase()}?`;
  armedRestore = { slot, button, timer: setTimeout(disarmRestore, RESTORE_CONFIRM_MS) };
}

function disarmRestore() {
  if (!armedRestore) {
    return;
  }
  clearTimeout(armedRestore.timer);
  armedRestore.button.textContent = `Restore ${armedRestore.slot.toUpperCase()}`;
  armedRestore = null;
}

// mode "use" activates/shares an existing passphrase; mode "reset" forces a
// brand-new key (rotation). See shared/sync-core/crypto.global.js for the semantics.
async function saveSyncPassphrase(mode) {
  await executeAction(
    async () => {
      const result = await send("setSyncPassphrase", {
        passphrase: syncPassphraseInput.value,
        mode,
      });
      if (result.passphraseActive || result.pending) {
        syncPassphraseInput.value = "";
      }
      return result;
    },
    (result) => ({
      message: result.passphraseActive
        ? mode === "reset"
          ? "New sync passphrase is active."
          : "Sync passphrase is active."
        : result.message || "Passphrase saved.",
    }),
  );
  await refreshCryptoStatus();
}

async function refreshCryptoStatus() {
  try {
    const cryptoState = await send("getSyncCryptoState");
    if (!cryptoState) {
      syncPassphraseStatus.textContent = "";
      return;
    }
    if (cryptoState.pending) {
      syncPassphraseStatus.textContent =
        "Passphrase pending - pull from the cloud once to activate it.";
    } else if (cryptoState.passphraseActive) {
      syncPassphraseStatus.textContent =
        "Passphrase protection active on this device.";
    } else {
      syncPassphraseStatus.textContent =
        "Optional. Use the same passphrase on every device to enable multi-device sync.";
    }
  } catch {
    syncPassphraseStatus.textContent = "";
  }
}

// chrome.storage.session may be absent on some Android forks (see popup.js
// for the shared fallback helpers).
function saveSyncConfigDraft() {
  const apiCodeValue = syncApiCode.value.trim();
  browsezSessionRemove(SYNC_KEYS.apiCode);
  chrome.storage.local.set({
    [SYNC_KEYS.apiCode]: apiCodeValue,
    [SYNC_KEYS.workerUrl]: syncWorkerUrl.value.trim(),
    [SYNC_KEYS.ready]: false,
    [SYNC_KEYS.readyProfiles]: {},
    [SYNC_KEYS.revision]: null,
  });
}

function toggleSettingsView() {
  settingsOpen = !settingsOpen;
  setStatus("");
  render();
}

function findActiveSite() {
  if (!activeInfo?.normalized) {
    return null;
  }
  return (
    state.sites.find((site) => {
      const host = activeInfo.normalized.host;
      return host === site.host || host.endsWith(`.${site.host}`);
    }) || null
  );
}
