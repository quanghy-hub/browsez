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

    // writeChain dưới đây CHỈ tuần tự hoá ghi trong cùng một realm: popup, content
    // script và service worker mỗi nơi có một instance module riêng. Ghi đồng thời
    // từ realm khác được phát hiện bằng write token: mỗi lần ghi tạo token mới ngay
    // trong cùng payload với config, updateConfig kiểm tra token trước và sau khi
    // ghi; token đã đổi nghĩa là realm khác vừa ghi xen vào, nên đọc lại config mới
    // nhất và áp dụng updater lần nữa thay vì âm thầm ghi đè. Nhờ token duy nhất cho
    // từng lần ghi, kể cả khi hai realm cùng ghi đè token cũ thì realm ghi trước
    // vẫn phát hiện được qua lần đọc kiểm tra.
    const CONFIG_WRITE_TOKEN_KEY = 'gestureConfigWriteToken';
    let writeTokenCounter = 0;

    const nextWriteToken = () =>
        `${Date.now().toString(36)}.${(++writeTokenCounter).toString(36)}.${Math.random().toString(36).slice(2)}`;

    const readWriteToken = async () => {
        const result = await getLocal([CONFIG_WRITE_TOKEN_KEY]);
        const token = result[CONFIG_WRITE_TOKEN_KEY];
        return typeof token === 'string' ? token : '';
    };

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

    // Ghi config + token + cache profile trong MỘT setLocal để ba giá trị luôn khớp
    // nhau (profile không thể bị lật giữa hai lần ghi và cache không còn lặng lẽ
    // thất bại). Trả về token đã ghi, hoặc '' nếu expectedToken không còn khớp.
    const writeConfigUnlocked = async (normalized, expectedToken) => {
        const result = await getLocal([CONFIG_WRITE_TOKEN_KEY, 'gestureSyncProfile', 'gestureSyncProfiles']);
        const currentToken = typeof result[CONFIG_WRITE_TOKEN_KEY] === 'string' ? result[CONFIG_WRITE_TOKEN_KEY] : '';
        if (expectedToken !== null && currentToken !== expectedToken) return '';
        const activeProfile = result.gestureSyncProfile || 'macbook';
        const storedProfiles = result.gestureSyncProfiles;
        const profiles = storedProfiles && typeof storedProfiles === 'object' ? { ...storedProfiles } : {};
        profiles[activeProfile] = {
            settings: {
                schema: 1,
                config: normalized
            }
        };
        const token = nextWriteToken();
        await setLocal({ [STORAGE_KEY]: normalized, [CONFIG_WRITE_TOKEN_KEY]: token, gestureSyncProfiles: profiles });
        return token;
    };

    const saveConfigUnlocked = async (config) => {
        const normalized = normalizeConfig(config);
        // Chủ đích của saveConfig là ghi đè toàn bộ snapshot (kể cả khi realm khác
        // vừa ghi): không retry, nhưng token mới vẫn giúp updateConfig của realm
        // khác phát hiện và áp lại thay đổi của nó lên trên snapshot này.
        await writeConfigUnlocked(normalized, null);
        return normalized;
    };

    const saveConfig = (config) => enqueueWrite(() => saveConfigUnlocked(config));

    const MAX_UPDATE_ATTEMPTS = 8;

    const updateConfigUnlocked = async (updater) => {
        for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt++) {
            const read = await getLocal([STORAGE_KEY, CONFIG_WRITE_TOKEN_KEY]);
            const expectedToken = typeof read[CONFIG_WRITE_TOKEN_KEY] === 'string' ? read[CONFIG_WRITE_TOKEN_KEY] : '';
            const draft = deepClone(normalizeConfig(read[STORAGE_KEY]));
            const nextValue = typeof updater === 'function' ? updater(draft) : updater;
            const normalized = normalizeConfig(nextValue || draft);
            const token = await writeConfigUnlocked(normalized, expectedToken);
            if (token && (await readWriteToken()) === token) return normalized;
        }
        throw new Error('[GestureExtension][storage] updateConfig: cấu hình bị ghi đồng thời từ ngữ cảnh khác quá nhiều lần liên tiếp');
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
