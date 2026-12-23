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

  // Restore replaces local state with the backup (no merge), so deleting a
  // link after the backup and restoring brings it back, and links/groups added
  // since the backup go away — locally, in the cloud and on other devices.
  async function restoreFromBackup(slot, prefetchedSnapshot = null) {
    if (state.isRestoring) return;
    state.isRestoring = true;
    try {
      if (state.activePushPromise) {
        await state.activePushPromise.catch(() => {});
      }
      const label = slot === 'a' ? 'A' : 'B';
      setSyncStatus(`Restoring backup ${label}...`);

      const config = getSyncSettings(dom);
      const snapshot =
        prefetchedSnapshot || (await pullCloudflareBackup(config.workerUrl, config.apiCode, slot));
      const cloud = await pullCloudflareState(config.workerUrl, config.apiCode);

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
      const updated = await pushCloudflareState(
        config.workerUrl,
        config.apiCode,
        getState(),
        Number.isSafeInteger(cloud?.revision) ? cloud.revision : getRevision()
      );
      applyRemoteState(updated);
      if (updated?.syncConflict) {
        state.hasPendingLocalChanges = true;
        saveSyncPending(true);
        ctx.scheduleAutoSync(CONFLICT_RETRY_MS);
      } else if (state.pendingEpoch === pushedEpoch) {
        state.hasPendingLocalChanges = false;
        saveSyncPending(false);
      }
      saveData({ skipAutoSync: true });
      render();
      refreshSettingsControls();
      setSyncStatus(
        `✓ Restored backup ${label} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
        'ok'
      );
    } finally {
      state.isRestoring = false;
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
