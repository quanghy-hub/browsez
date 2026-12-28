(() => {
    const ext = globalThis.GestureExtension;
    const stateManager = ext.shared.cloudflareSyncState;
    const api = ext.shared.cloudflareSyncApi;
    const AUTO_SYNC_DELAY = 10000;
    const AUTO_SYNC_MAX_DELAY = 300000;
    const AUTO_SYNC_ALARM_NAME = 'gesture-ext/cloudflare-auto-sync';

    let autoSyncTimer = 0;
    let autoSyncRunning = false;
    let pendingReschedule = false;
    let syncFailed = false;
    let consecutiveFailures = 0;
    let alarmListenerRegistered = false;
    let latestGetConfig = null;
    let latestOnStatus = null;

    const nextAutoSyncDelay = () => Math.min(AUTO_SYNC_DELAY * 2 ** consecutiveFailures, AUTO_SYNC_MAX_DELAY);

    const getAlarmsApi = () => {
        const alarms = globalThis.chrome?.alarms;
        return alarms && typeof alarms.create === 'function' && typeof alarms.onAlarm?.addListener === 'function' ? alarms : null;
    };

    const clearScheduled = () => {
        if (autoSyncTimer) {
            clearTimeout(autoSyncTimer);
            autoSyncTimer = 0;
        }
        const alarms = getAlarmsApi();
        if (alarms?.clear) {
            Promise.resolve(alarms.clear(AUTO_SYNC_ALARM_NAME)).catch(() => {});
        }
    };

    const runAutoSync = async () => {
        if (autoSyncRunning) {
            pendingReschedule = true;
            return;
        }
        autoSyncRunning = true;
        pendingReschedule = false;
        syncFailed = false;
        const getConfig = latestGetConfig || (() => ext.shared.storage?.getConfig?.());
        const onStatus = latestOnStatus;
        try {
            // Reload fresh settings at fire time in case mode/credentials changed during delay.
            const settings = await stateManager.loadSettings();
            if (settings.mode !== 'auto' || !settings.workerUrl || !settings.apiCode || settings.authFailed || settings.mergeConflict) {
                return;
            }
            if (!settings.ready) {
                const boot = await api.bootstrapProfile(settings);
                if (boot.action === 'pulled') {
                    consecutiveFailures = 0;
                    const message = `Pulled cloud profile · ${stateManager.statusSuffix(boot.state?.revision)}`;
                    await stateManager.persistStatus(message, 'ok');
                    onStatus?.(message, 'ok');
                    return;
                }
            }
            const config = typeof getConfig === 'function' ? await getConfig() : null;
            if (!config) return;
            const state = await api.pushConfig(config);
            consecutiveFailures = 0;
            const message = `Auto sync succeeded · ${stateManager.statusSuffix(state?.revision)}`;
            await stateManager.persistStatus(message, 'ok');
            onStatus?.(message, 'ok');
        } catch (error) {
            // 409 'without a merge base' là terminal: retry bao nhiêu cũng vậy
            // cho tới khi pull (markReady) hoặc đổi settings xoá latch.
            const isMergeBaseMissing =
                error?.code === 'MERGE_BASE_MISSING' ||
                (error?.status === 409 && /without a merge base/i.test(String(error?.message || '')));
            if (isMergeBaseMissing) {
                await stateManager.setMergeConflict?.(true);
            } else if (error.status === 401) {
                await stateManager.setAuthFailed?.(true);
            } else {
                consecutiveFailures += 1;
                // Lỗi tạm thời (500/timeout/mạng): phải hẹn lại lượt thử với
                // backoff ở finally, nếu không sync đứng yên tới lần sửa setting
                // kế tiếp. 401 đã latch authFailed nên scheduleAutoSync tự bỏ qua.
                syncFailed = true;
            }
            const message = `Auto sync failed: ${error.message}`;
            await stateManager.persistStatus(message, 'err');
            onStatus?.(message, 'err');
            console.error('[GestureExtension] Cloudflare auto sync failed', error);
        } finally {
            autoSyncRunning = false;
            if (pendingReschedule || syncFailed) {
                pendingReschedule = false;
                syncFailed = false;
                await scheduleAutoSync(latestGetConfig, latestOnStatus);
            }
        }
    };

    const ensureAlarmListener = (alarms) => {
        if (alarmListenerRegistered) return;
        alarms.onAlarm.addListener((alarm) => {
            if (alarm?.name === AUTO_SYNC_ALARM_NAME) {
                return runAutoSync();
            }
            return undefined;
        });
        alarmListenerRegistered = true;
    };

    // Register eagerly at load: a restarted service worker that only wakes for this
    // alarm must already have the listener attached, or the wake is missed.
    // ensureAlarmListener guards against double registration when scheduleAutoSync runs.
    const alarmsAtLoad = getAlarmsApi();
    if (alarmsAtLoad) ensureAlarmListener(alarmsAtLoad);

    const scheduleAutoSync = async (getConfig, onStatus) => {
        latestGetConfig = typeof getConfig === 'function' ? getConfig : latestGetConfig;
        latestOnStatus = typeof onStatus === 'function' ? onStatus : null;

        if (autoSyncRunning) {
            pendingReschedule = true;
            return;
        }

        clearScheduled();

        const settings = await stateManager.loadSettings();
        if (settings.mode !== 'auto') return;
        if (!settings.workerUrl || !settings.apiCode) return;
        // A 401 latched auth-failed state: retrying on every config change would spam
        // the worker until the user fixes the API code (which clears the latch).
        if (settings.authFailed) return;
        // Tương tự authFailed: 409-no-base đã latch thì không hẹn lại; pull
        // thành công (markReady) hoặc đổi credentials (saveSettings) mới xoá.
        if (settings.mergeConflict) return;

        const delayMs = nextAutoSyncDelay();
        const alarms = getAlarmsApi();
        if (alarms) {
            ensureAlarmListener(alarms);
            alarms.create(AUTO_SYNC_ALARM_NAME, { delayInMinutes: Math.max(delayMs / 60000, 0.5) });
            return;
        }

        autoSyncTimer = setTimeout(() => {
            autoSyncTimer = 0;
            return runAutoSync();
        }, delayMs);
    };

    ext.shared.cloudflareSyncAuto = {
        scheduleAutoSync
    };
})();
