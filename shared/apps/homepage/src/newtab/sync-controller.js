import {
  bindSyncCredentialInputs,
  getSyncSettings,
  isValidWorkerUrl,
  loadSyncLastPullAt,
  loadSyncPending,
  loadSyncReady,
  loadSavedSyncCredentials,
  loadSavedSyncRevision,
  loadSavedSyncStatuses,
  saveSyncLastPullAt,
  saveSyncPending,
  saveSyncReady,
  saveSyncRevision,
  setSyncStatus as updateSyncStatus,
  setVerifyStatus as updateVerifyStatus
} from './cloudflare-sync.js';

import {
  pullCloudflareBackup,
  pullCloudflareState,
  pushCloudflareBackup,
  pushCloudflareState,
  verifyCloudflareSync
} from './sync-api.js';

// Background pulls while a tab stays visible; switching to the tab still pulls
// right away (spaced by VISIBLE_PULL_MIN_MS).
export const AUTO_RESTORE_INTERVAL_MS = 60 * 1000;
const VISIBLE_PULL_MIN_MS = 5 * 1000;
const CONFLICT_RETRY_MS = 3 * 1000;
// A new tab skips its startup pull when any tab pulled this recently (and nothing is pending).
export const STARTUP_PULL_MIN_MS = 15 * 1000;
// Restore replaces data on every device: the first click shows what the backup holds, a second
// click within this window restores it.
export const RESTORE_CONFIRM_MS = 8 * 1000;

export function createSyncController({
  applyImportedState,
  dom,
  getRevision,
  getState,
  persistCurrentProfile,
  refreshSettingsControls,
  render,
  replaceState,
  saveData,
  setRevision,
  switchProfile
}) {
  let autoSyncTimer = null;
  let autoRestoreTimer = null;
  let isPushing = false;
  let isRestoring = false;
  let isBootstrapping = false;
  let syncReady = false;

  // Mirror of the persisted syncPending flag: set by saveData on every edit,
  // cleared only after a confirmed push. Covers edits whose debounced push
  // never ran (tab closed, mobile browser killed the frozen page...).
  let hasPendingLocalChanges = false;

  // Bumped whenever a sync is scheduled (i.e. new local edits exist). Lets a
  // finishing push tell whether its snapshot already included every edit.
  let pendingEpoch = 0;

  // Auto-restore pulls happen immediately when a tab becomes visible and on a
  // light interval while it stays visible; nothing runs while hidden or closed.
  let lastAutoRestoreAt = 0;
  let autoRestoreErrorVisible = false;

  function setSyncStatus(msg, type = '') {
    updateSyncStatus(dom, msg, type);
  }

  function setVerifyStatus(msg, type = '') {
    updateVerifyStatus(dom, msg, type);
  }

  function formatSyncStamp(date = new Date()) {
    return date.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  }

  function revisionText(revision = getRevision()) {
    return Number.isSafeInteger(revision) ? `revision ${revision}` : 'revision -';
  }

  function applyRemoteState(imported) {
    applyImportedState(imported);
    if (Number.isSafeInteger(imported?.revision)) {
      setRevision(imported.revision);
      saveSyncRevision(imported.revision);
    }
  }

  function describeSyncResult(updated) {
    if (updated?.syncMerged) return 'B synced with newer cloud data';
    if (updated?.syncConflict) return 'B was busy; merged cloud data, retrying push';
    return 'B synced';
  }

  async function pushToCloudflare(showStatus = true) {
    persistCurrentProfile();
    if (showStatus) setSyncStatus('Pushing to B...');

    isPushing = true;
    let updated;
    const pushedEpoch = pendingEpoch;
    try {
      const config = getSyncSettings(dom);
      updated = await pushCloudflareState(
        config.workerUrl,
        config.apiCode,
        getState(),
        getRevision()
      );
      applyRemoteState(updated);
      syncReady = true;
      saveSyncReady(true);
      if (updated?.syncConflict) {
        // Both PUTs lost the revision race: the cloud does NOT have our edits
        // yet. Keep them pending (merged into local state) and retry shortly.
        hasPendingLocalChanges = true;
        saveSyncPending(true);
      } else if (pendingEpoch === pushedEpoch) {
        // No edits landed while pushing — the cloud now has everything.
        hasPendingLocalChanges = false;
        saveSyncPending(false);
      }
      saveData({ skipAutoSync: true });
      refreshSettingsControls();
    } finally {
      isPushing = false;
    }

    if (updated?.syncConflict) scheduleAutoSync(CONFLICT_RETRY_MS);

    if (showStatus) {
      setSyncStatus(
        `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
        'ok'
      );
    }
    return updated;
  }

  async function pushBackupA() {
    setSyncStatus('Syncing A...');
    // Backup A copies the cloud state, so un-pushed local edits go up first.
    await flushPendingPush();
    const config = getSyncSettings(dom);
    const backup = await pushCloudflareBackup(config.workerUrl, config.apiCode, 'a');
    setSyncStatus(`✓ A synced · ${revisionText(backup?.revision)} · ${formatSyncStamp()}`, 'ok');
    return backup;
  }

  function hasUnpushedChanges() {
    return Boolean(autoSyncTimer) || hasPendingLocalChanges;
  }

  // Pushes local edits immediately instead of waiting out the debounce. Used
  // when the tab hides/unloads and before any pull applies remote state, so
  // un-pushed edits are never lost or overwritten by an older cloud copy.
  async function flushPendingPush() {
    if (!hasUnpushedChanges()) return false;
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return false;

    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
    await pushToCloudflare(false);
    return true;
  }

  // Restore replaces local state with the backup (no merge), so deleting a
  // link after the backup and restoring brings it back, and links/groups added
  // since the backup go away — locally, in the cloud and on other devices.
  async function restoreFromBackup(slot, prefetchedSnapshot = null) {
    const label = slot === 'a' ? 'A' : 'B';
    setSyncStatus(`Restoring backup ${label}...`);

    const config = getSyncSettings(dom);
    const snapshot =
      prefetchedSnapshot || (await pullCloudflareBackup(config.workerUrl, config.apiCode, slot));
    const cloud = await pullCloudflareState(config.workerUrl, config.apiCode);

    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
    pendingEpoch += 1;
    replaceState(snapshot, cloud);
    saveData({ skipAutoSync: true });
    render();
    refreshSettingsControls();

    const pushedEpoch = pendingEpoch;
    const updated = await pushCloudflareState(
      config.workerUrl,
      config.apiCode,
      getState(),
      Number.isSafeInteger(cloud?.revision) ? cloud.revision : getRevision()
    );
    applyRemoteState(updated);
    if (updated?.syncConflict) {
      hasPendingLocalChanges = true;
      saveSyncPending(true);
      scheduleAutoSync(CONFLICT_RETRY_MS);
    } else if (pendingEpoch === pushedEpoch) {
      hasPendingLocalChanges = false;
      saveSyncPending(false);
    }
    saveData({ skipAutoSync: true });
    render();
    refreshSettingsControls();
    setSyncStatus(
      `✓ Restored backup ${label} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
      'ok'
    );
  }

  function scheduleAutoSync(delayOverrideMs) {
    pendingEpoch += 1; // New (or not-yet-confirmed) local edits exist.
    clearTimeout(autoSyncTimer);
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) {
      return;
    }
    if (!syncReady) {
      bootstrapCloud()
        .then((isReady) => {
          if (isReady) scheduleAutoSync();
        })
        .catch((err) => {
          setSyncStatus('✗ Cloud check error: ' + err.message, 'err');
        });
      return;
    }
    const delayMs = Number.isFinite(delayOverrideMs)
      ? delayOverrideMs
      : Math.max(1, config.delaySeconds || 5) * 1000;

    autoSyncTimer = setTimeout(async () => {
      autoSyncTimer = null;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        // Defer network traffic while the tab is hidden; reschedule instead.
        scheduleAutoSync();
        return;
      }
      try {
        const updated = await pushToCloudflare(false);
        setSyncStatus(
          `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      } catch (err) {
        setSyncStatus('✗ Auto sync error: ' + err.message, 'err');
        if (err.message === 'Failed to fetch' || err.message.toLowerCase().includes('network')) {
          setTimeout(() => scheduleAutoSync(), 15000);
        }
      }
    }, delayMs);
  }

  async function restoreLatestFromB(_showStatus = false) {
    if (isPushing || isRestoring) return false;

    isRestoring = true;
    try {
      // Never let a remote snapshot overwrite edits that have not been pushed
      // yet — merge them into the cloud first.
      await flushPendingPush();

      const config = getSyncSettings(dom);
      const remote = await pullCloudflareState(config.workerUrl, config.apiCode);

      // A previous auto-restore error is now stale — clear it.
      if (autoRestoreErrorVisible) {
        autoRestoreErrorVisible = false;
        setSyncStatus('');
      }

      const remoteRevision = Number.isSafeInteger(remote?.revision) ? remote.revision : 0;
      const localRevision = Number.isSafeInteger(getRevision()) ? getRevision() : 0;

      saveSyncLastPullAt();
      if (remoteRevision <= localRevision) return false;

      applyRemoteState(remote);
      syncReady = true;
      saveSyncReady(true);
      saveData({ skipAutoSync: true });
      render();
      refreshSettingsControls();

      const msg = `B restored · ${revisionText(remoteRevision)} · ${formatSyncStamp()}`;
      setSyncStatus('✓ ' + msg, 'ok');
      return true;
    } finally {
      isRestoring = false;
    }
  }

  async function bootstrapCloud(options = {}) {
    const force = options?.force === true;
    if ((!force && syncReady) || isBootstrapping) return syncReady;

    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) {
      return false;
    }
    if (options?.startup === true && syncReady && !hasUnpushedChanges()) {
      const lastPullAt = await loadSyncLastPullAt();
      if (Date.now() - lastPullAt < STARTUP_PULL_MIN_MS) return true;
    }

    isBootstrapping = true;
    try {
      // Flush un-pushed local edits first so the revision comparison below
      // cannot clobber them with an older remote snapshot.
      await flushPendingPush();

      const remote = await pullCloudflareState(config.workerUrl, config.apiCode);
      saveSyncLastPullAt();
      const remoteRevision = Number.isSafeInteger(remote?.revision) ? remote.revision : 0;
      const localRevision = Number.isSafeInteger(getRevision()) ? getRevision() : 0;

      if (remoteRevision > 0 && remoteRevision > localRevision) {
        applyRemoteState(remote);
        saveData({ skipAutoSync: true });
        render();
        refreshSettingsControls();
        setSyncStatus(
          `✓ B restored · ${revisionText(remoteRevision)} · ${formatSyncStamp()}`,
          'ok'
        );
      }
      // When the cloud is at or behind the local revision, keep the local one:
      // adopting a smaller remote revision (e.g. after a worker/bucket reset)
      // would let stale cloud data overwrite newer local state later.

      syncReady = true;
      saveSyncReady(true);
      return true;
    } catch (err) {
      if (err.message === 'Failed to fetch') {
        setSyncStatus('✗ Cloud check failed (network/worker offline)', 'err');
      } else {
        setSyncStatus('✗ Cloud check error: ' + err.message, 'err');
      }
      return false;
    } finally {
      isBootstrapping = false;
    }
  }

  function autoRestoreFailure(err) {
    if (err.message === 'Failed to fetch' || err.message.toLowerCase().includes('network')) {
      return; // Transient network issues stay silent.
    }
    autoRestoreErrorVisible = true;
    setSyncStatus('✗ Auto restore error: ' + err.message, 'err');
  }

  function maybeAutoRestore(minIntervalMs = VISIBLE_PULL_MIN_MS) {
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return;
    if (document.visibilityState === 'hidden') return;

    if (Date.now() - lastAutoRestoreAt < minIntervalMs) return;
    lastAutoRestoreAt = Date.now();

    restoreLatestFromB(false).catch(autoRestoreFailure);
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') {
      maybeAutoRestore(VISIBLE_PULL_MIN_MS);
      return;
    }
    // Hidden: stop waiting for the debounce and flush pending edits now,
    // while the page can still finish the request. If it cannot (mobile may
    // freeze the page), the persisted pending flag retries on next open.
    flushPendingPush().catch(() => {});
  }

  function startAutoRestore() {
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return;

    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // A tab that stays visible never fires visibilitychange again, so keep a
    // light interval (one pull a minute) as a safety net for long-lived tabs;
    // hidden tabs do nothing here. The tick only uses the short visibility
    // throttle so a recent visibility pull cannot make it skip a minute.
    clearInterval(autoRestoreTimer);
    autoRestoreTimer = setInterval(() => {
      if (document.visibilityState === 'visible') maybeAutoRestore(VISIBLE_PULL_MIN_MS);
    }, AUTO_RESTORE_INTERVAL_MS);
  }

  function bind() {
    // Closing/reloading the page kills the debounced push — flush first.
    // Best effort: if the request cannot finish, the persisted pending flag
    // makes the next open push before pulling.
    window.addEventListener('pagehide', () => {
      flushPendingPush().catch(() => {});
    });

    bindSyncCredentialInputs(dom, {
      onProfileChange: switchProfile,
      onConfigChange: () => {
        syncReady = false;
        const raw = dom.syncWorkerUrlInput.value.trim();
        if (raw && !isValidWorkerUrl(raw)) {
          setVerifyStatus('✗ Invalid Worker URL (use https://…)', 'err');
          return;
        }
        bootstrapCloud()
          .then(() => startAutoRestore())
          .catch((err) => {
            setSyncStatus('✗ Cloud check error: ' + err.message, 'err');
          });
      },
      onDelayChange: () => {
        const hasPendingPush = !!autoSyncTimer;
        startAutoRestore();
        if (hasPendingPush) {
          scheduleAutoSync();
        }
      }
    });

    dom.verifySyncBtn.addEventListener('click', async () => {
      try {
        dom.verifySyncBtn.disabled = true;
        setVerifyStatus('Testing connection...');

        await bootstrapCloud({ force: true });
        const config = getSyncSettings(dom);
        const remote = await verifyCloudflareSync(config.workerUrl, config.apiCode);
        setVerifyStatus(
          `✓ Connected to Worker successfully · ${revisionText(remote.revision || 0)} · ${formatSyncStamp()}`,
          'ok'
        );
        startAutoRestore();
      } catch (err) {
        setVerifyStatus('✗ Connection failed · ' + err.message, 'err');
      } finally {
        dom.verifySyncBtn.disabled = false;
      }
    });

    dom.syncPush.addEventListener('click', async () => {
      dom.syncPush.disabled = true;
      try {
        await pushBackupA();
      } catch (err) {
        setSyncStatus('✗ Error: ' + err.message, 'err');
      } finally {
        dom.syncPush.disabled = false;
      }
    });

    if (dom.syncPush) dom.syncPush.title = 'Copy the current cloud data into backup A now';
    if (dom.syncRestoreA) dom.syncRestoreA.title = 'Daily backup (made around 01:00)';
    if (dom.syncRestoreB) {
      dom.syncRestoreB.title =
        'Data from before your latest changes (refreshed at most once an hour)';
    }
    [
      ['a', dom.syncRestoreA],
      ['b', dom.syncRestoreB]
    ].forEach(([slot, button]) => {
      button?.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await onRestoreClick(slot, button);
        } catch (err) {
          disarmRestore();
          setSyncStatus(`✗ Restore ${slot.toUpperCase()} error: ` + err.message, 'err');
        } finally {
          button.disabled = false;
        }
      });
    });
  }

  let armedRestore = null;

  function disarmRestore() {
    if (!armedRestore) return;
    clearTimeout(armedRestore.timer);
    armedRestore.button.textContent = armedRestore.label;
    armedRestore = null;
  }

  // First click: fetch the backup and say what it holds. Second click (same slot, in time): restore it.
  async function onRestoreClick(slot, button) {
    if (armedRestore?.slot === slot) {
      const { snapshot } = armedRestore;
      disarmRestore();
      await restoreFromBackup(slot, snapshot);
      return;
    }
    disarmRestore();
    const config = getSyncSettings(dom);
    const snapshot = await pullCloudflareBackup(config.workerUrl, config.apiCode, slot);
    const label = slot.toUpperCase();
    const savedAt = Date.parse(snapshot?.backupUpdatedAt || '');
    const when = Number.isFinite(savedAt) ? formatSyncStamp(new Date(savedAt)) : 'an unknown time';
    const linkCount = Array.isArray(snapshot?.links) ? snapshot.links.length : 0;
    armedRestore = {
      slot,
      snapshot,
      button,
      label: button.textContent,
      timer: setTimeout(disarmRestore, RESTORE_CONFIRM_MS)
    };
    button.textContent = `Confirm ${label}?`;
    setSyncStatus(
      `Backup ${label} is from ${when} (${linkCount} links) and replaces the links on every device. Click "Confirm ${label}?" to restore.`
    );
  }

  return {
    bind,
    loadSavedCredentials: () => loadSavedSyncCredentials(dom),
    loadSavedReady: async () => {
      syncReady = await loadSyncReady();
      return syncReady;
    },
    loadSavedPending: async () => {
      hasPendingLocalChanges = await loadSyncPending();
      return hasPendingLocalChanges;
    },
    loadSavedRevision: loadSavedSyncRevision,
    loadSavedStatuses: () => loadSavedSyncStatuses(dom),
    restoreFromBackup,
    scheduleAutoSync,
    bootstrapCloud,
    startAutoRestore
  };
}
