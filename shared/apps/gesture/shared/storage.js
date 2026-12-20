// @ts-check
(() => {
    const ext = globalThis.GestureExtension;
    const { STORAGE_KEY, normalizeConfig, deepClone } = ext.shared.config;
    let memoryStore = {};

    const hasStorageApi = () => !!globalThis.chrome?.storage?.local;

    const getRuntimeErrorMessage = () => globalThis.chrome?.runtime?.lastError?.message;

    const getLocal = (keys) =>
        new Promise((resolve, reject) => {
            if (!hasStorageApi()) {
                const list = Array.isArray(keys) ? keys : [keys];
                const result = {};
                list.filter((key) => typeof key === 'string').forEach((key) => {
                    if (Object.prototype.hasOwnProperty.call(memoryStore, key)) {
                        result[key] = memoryStore[key];
                    }
                });
                resolve(result);
                return;
            }

            chrome.storage.local.get(keys, (result) => {
                const runtimeError = getRuntimeErrorMessage();
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(result || {});
            });
        });

    const setLocal = (payload) =>
        new Promise((resolve, reject) => {
            if (!hasStorageApi()) {
                memoryStore = {
                    ...memoryStore,
                    ...(payload && typeof payload === 'object' ? payload : {})
                };
                resolve();
                return;
            }

            chrome.storage.local.set(payload, () => {
                const runtimeError = getRuntimeErrorMessage();
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve();
            });
        });

    const removeLocal = (keys) =>
        new Promise((resolve, reject) => {
            const list = (Array.isArray(keys) ? keys : [keys]).filter((key) => typeof key === 'string');
            if (!hasStorageApi()) {
                list.forEach((key) => {
                    delete memoryStore[key];
                });
                resolve();
                return;
            }

            chrome.storage.local.remove(list, () => {
                const runtimeError = getRuntimeErrorMessage();
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve();
            });
        });

    const getConfig = async () => {
        const result = await getLocal([STORAGE_KEY]);
        return normalizeConfig(result[STORAGE_KEY]);
    };

    // Promise-chain lock: serializes every config write (including saveConfig's
    // gestureSyncProfiles cache RMW) so concurrent popup/content saves cannot
    // interleave read-modify-write cycles and overwrite each other.
    /** @type {Promise<unknown>} */
    let writeChain = Promise.resolve();
    /**
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    const enqueueWrite = (task) => {
        const result = writeChain.then(task, task);
        writeChain = result.catch(() => {});
        return result;
    };

    const saveConfigUnlocked = async (config) => {
        const normalized = normalizeConfig(config);
        await setLocal({ [STORAGE_KEY]: normalized });
        try {
            const activeProfileResult = await getLocal(['gestureSyncProfile', 'gestureSyncProfiles']);
            const activeProfile = activeProfileResult.gestureSyncProfile || 'macbook';
            const profiles = activeProfileResult.gestureSyncProfiles || {};
            profiles[activeProfile] = {
                settings: {
                    schema: 1,
                    config: normalized
                }
            };
            await setLocal({ gestureSyncProfiles: profiles });
        } catch (error) {
            console.error('[GestureExtension][storage] Failed to cache profile settings', error);
        }
        return normalized;
    };

    const saveConfig = (config) => enqueueWrite(() => saveConfigUnlocked(config));

    const updateConfigUnlocked = async (updater) => {
        const current = await getConfig();
        const draft = deepClone(current);
        const nextValue = typeof updater === 'function' ? updater(draft) : updater;
        return saveConfigUnlocked(nextValue || draft);
    };

    const updateConfig = (updater) => enqueueWrite(() => updateConfigUnlocked(updater));

    const saveVideoLayout = async (layout) => {
        if (!layout || typeof layout !== 'object') return;
        return updateConfig((draft) => {
            draft.videoFloating = draft.videoFloating || {};
            draft.videoFloating.layout = {
                top: layout.top,
                left: layout.left,
                width: layout.width,
                height: layout.height,
                borderRadius: layout.borderRadius
            };
            return draft;
        });
    };

    ext.shared.storage = {
        getLocal,
        setLocal,
        removeLocal,
        getConfig,
        saveConfig,
        updateConfig,
        saveVideoLayout
    };
})();
