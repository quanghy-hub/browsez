(() => {
    const ext = globalThis.GestureExtension;
    const stateManager = ext.shared.cloudflareSyncState;
    const api = ext.shared.cloudflareSyncApi;
    const AUTO_SYNC_DELAY = 10000;
    const AUTO_SYNC_MAX_DELAY = 300000;

    let autoSyncTimer = 0;
    let autoSyncRunning = false;
    let consecutiveFailures = 0;

    const nextAutoSyncDelay = () => Math.min(AUTO_SYNC_DELAY * 2 ** consecutiveFailures, AUTO_SYNC_MAX_DELAY);

    const scheduleAutoSync = async (getConfig, onStatus) => {
        if (autoSyncTimer) {
            clearTimeout(autoSyncTimer);
            autoSyncTimer = 0;
        }

        const settings = await stateManager.loadSettings();
        if (!settings.workerUrl || !settings.apiCode) return;
        // A 401 latched auth-failed state: retrying on every config change would spam
        // the worker until the user fixes the API code (which clears the latch).
        if (settings.authFailed) return;

        autoSyncTimer = setTimeout(async () => {
            if (autoSyncRunning) return;
            autoSyncRunning = true;
            try {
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
                if (error.status === 401) {
                    await stateManager.setAuthFailed?.(true);
                } else {
                    consecutiveFailures += 1;
                }
                const message = `Auto sync failed: ${error.message}`;
                await stateManager.persistStatus(message, 'err');
                onStatus?.(message, 'err');
                console.error('[GestureExtension] Cloudflare auto sync failed', error);
            } finally {
                autoSyncRunning = false;
            }
        }, nextAutoSyncDelay());
    };

    ext.shared.cloudflareSyncAuto = {
        scheduleAutoSync
    };
})();
