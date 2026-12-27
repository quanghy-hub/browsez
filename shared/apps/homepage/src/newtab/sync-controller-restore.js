import { getSyncSettings, saveSyncPending } from './cloudflare-sync.js';
import { pullCloudflareBackup, pullCloudflareState, pushCloudflareState } from './sync-api.js';
import { CONFLICT_RETRY_MS } from './sync-controller-push.js';

// Restore replaces data on every device: the first click shows what the backup holds, a second
// click within this window restores it.
export const RESTORE_CONFIRM_MS = 8 * 1000;

export function createRestoreOps(ctx) {
  const {
    applyRemoteState,
    dom,
    formatSyncStamp,
    getRevision,
    getState,
    refreshSettingsControls,
    render,
    replaceState,
    revisionText,
    saveData,
    setSyncStatus
  } = ctx;
  const state = ctx.state;

  function captureEpoch() {
    if (typeof ctx.captureSyncEpoch === 'function') return ctx.captureSyncEpoch();
    return { pendingEpoch: state.pendingEpoch, configEpoch: state.configEpoch || 0, configKey: '' };
  }

  function epochStale(cap) {
    return typeof ctx.isStaleSyncEpoch === 'function' ? ctx.isStaleSyncEpoch(cap) : false;
  }

  function isTransient(err) {
    return typeof ctx.isTransientSyncError === 'function' ? ctx.isTransientSyncError(err) : false;
  }

  // Restore replaces local state with the backup (no merge), so deleting a
  // link after the backup and restoring brings it back, and links/groups added
  // since the backup go away — locally, in the cloud and on other devices.
  async function restoreFromBackup(slot, prefetchedSnapshot = null) {
    if (state.isRestoring || state.isBackupRestoring || state.disposed) return;
    const opEpoch = captureEpoch();
    // A failing in-flight push must surface before we destructively replace
    // local state — never swallow it and restore on top of a lost push.
    if (state.activePushPromise) {
      try {
        await state.activePushPromise;
      } catch (err) {
        setSyncStatus(
          '✗ Restore aborted: the pending sync failed (' +
            (err?.message ?? String(err)) +
            '). Local data was kept.',
          'err'
        );
        if (isTransient(err)) ctx.scheduleRetry?.();
        return;
      }
    }
    if (epochStale(opEpoch) || state.disposed) return;

    state.isRestoring = true;
    state.isBackupRestoring = true;
    try {
      const label = slot === 'a' ? 'A' : 'B';
      setSyncStatus(`Restoring backup ${label}...`);

      const config = getSyncSettings(dom);
      const snapshot =
        prefetchedSnapshot || (await pullCloudflareBackup(config.workerUrl, config.apiCode, slot));
      const cloud = await pullCloudflareState(config.workerUrl, config.apiCode);

      if (epochStale(opEpoch) || state.disposed) {
        setSyncStatus('✗ Restore cancelled: sync settings/profile changed.', 'err');
        return;
      }

      clearTimeout(state.autoSyncTimer);
      state.autoSyncTimer = null;
      state.pendingEpoch += 1;
      state.hasPendingLocalChanges = true;
      saveSyncPending(true);
      replaceState(snapshot, cloud);
      saveData({ skipAutoSync: true });
      render();
      refreshSettingsControls();

      const pushedEpoch = state.pendingEpoch;
      let pushRun;
      pushRun = (async () => {
        const updated = await pushCloudflareState(
          config.workerUrl,
          config.apiCode,
          getState(),
          Number.isSafeInteger(cloud?.revision) ? cloud.revision : getRevision()
        );
        if (!epochStale(opEpoch) && !state.disposed) {
          applyRemoteState(updated);
          if (updated?.syncConflict) {
            state.hasPendingLocalChanges = true;
            saveSyncPending(true);
          } else if (state.pendingEpoch === pushedEpoch) {
            state.hasPendingLocalChanges = false;
            saveSyncPending(false);
          }
          saveData({ skipAutoSync: true });
          render();
          refreshSettingsControls();
        }
        return updated;
      })();
      // Tracked so concurrent pushes/flushes join (or wait for) this write.
      state.activePushPromise = pushRun;

      let updated;
      try {
        updated = await pushRun;
      } catch (err) {
        state.hasPendingLocalChanges = true;
        saveSyncPending(true);
        if (isTransient(err)) ctx.scheduleRetry?.();
        setSyncStatus(
          `✗ Backup ${label} restored locally but pushing it failed (${err?.message ?? String(err)}). ` +
            'It will retry syncing; do not edit until it succeeds.',
          'err'
        );
        return;
      } finally {
        if (state.activePushPromise === pushRun) state.activePushPromise = null;
      }

      if (epochStale(opEpoch) || state.disposed) return;

      if (updated?.syncConflict) {
        ctx.scheduleAutoSync?.(CONFLICT_RETRY_MS);
        setSyncStatus(
          `✓ Restored backup ${label} locally; cloud was busy (conflict) — merged data will sync, retrying push · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      } else if (updated?.syncMerged) {
        if (state.pendingEpoch !== pushedEpoch) ctx.scheduleAutoSync?.();
        setSyncStatus(
          `✓ Restored backup ${label} · merged with newer cloud data · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      } else {
        if (state.pendingEpoch !== pushedEpoch) ctx.scheduleAutoSync?.();
        setSyncStatus(
          `✓ Restored backup ${label} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      }
    } finally {
      state.isRestoring = false;
      state.isBackupRestoring = false;
    }
  }

  function disarmRestore() {
    if (!state.armedRestore) return;
    clearTimeout(state.armedRestore.timer);
    state.armedRestore.button.textContent = state.armedRestore.label;
    state.armedRestore = null;
  }

  // First click: fetch the backup and say what it holds. Second click (same slot, in time): restore it.
  async function onRestoreClick(slot, button) {
    if (state.armedRestore?.slot === slot) {
      const { snapshot } = state.armedRestore;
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
    state.armedRestore = {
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

  return { disarmRestore, onRestoreClick, restoreFromBackup };
}
