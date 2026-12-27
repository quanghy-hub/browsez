(() => {
    const ext = globalThis.GestureExtension;
    const { normalizeConfig } = ext.shared.config;
    const stateManager = ext.shared.cloudflareSyncState;

    const sanitizeHeaderValue = globalThis.sanitizeHeaderValue || ((val) => String(val || '').trim());

    const getHeaders = (apiCode) => {
        const token = sanitizeHeaderValue(apiCode);
        if (!token) return null;
        return {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        };
    };

    const getEndpoint = (workerUrl) => {
        const base = stateManager.normalizeWorkerUrl(workerUrl);
        return base ? `${base}/sync/${stateManager.APP_ID}/state` : '';
    };

    const assertConfigured = (settings) => {
        const endpoint = getEndpoint(settings.workerUrl);
        const headers = getHeaders(settings.apiCode);

        if (!endpoint) throw new Error('Please enter Worker URL first');
        if (!headers) throw new Error('Please enter API code first');

        return { endpoint, headers };
    };

    const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

    const canonicalize = (value) => {
        if (Array.isArray(value)) return value.map(canonicalize);
        if (!isPlainObject(value)) return value;
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) {
                sorted[key] = canonicalize(value[key]);
            }
        }
        return sorted;
    };

    const sameValue = (left, right) => JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

    // Cả apiKey lẫn endpoint tùy biến đều không rời máy: endpoint trên cloud sẽ
    // quyết định nơi apiKey (được khôi phục khi pull) được gửi tới, nên endpoint
    // do máy khác/worker bị chiếm quyền đặt vào không bao giờ được tin.
    const stripProviderSecrets = (config) => {
        const clean = normalizeConfig(config);
        for (const service of ['translate', 'ocr']) {
            const providers = clean.apiServices?.[service]?.providers;
            if (!isPlainObject(providers)) continue;
            for (const provider of Object.values(providers)) {
                if (isPlainObject(provider)) {
                    provider.apiKey = '';
                    provider.endpoint = '';
                }
            }
        }
        return clean;
    };

    const preserveLocalApiKeys = (remoteConfig, localConfig) => {
        const merged = normalizeConfig(remoteConfig);
        for (const service of ['translate', 'ocr']) {
            const remoteProviders = merged.apiServices?.[service]?.providers;
            if (!isPlainObject(remoteProviders)) continue;
            const localProviders = localConfig?.apiServices?.[service]?.providers;
            for (const [providerId, remoteProvider] of Object.entries(remoteProviders)) {
                if (!isPlainObject(remoteProvider)) continue;
                const localProvider = isPlainObject(localProviders?.[providerId]) ? localProviders[providerId] : null;
                // Endpoint luôn là của máy này (hoặc mặc định khi chưa từng cấu hình):
                // khóa local chỉ được gắn lại trên chính endpoint local đó.
                remoteProvider.endpoint = typeof localProvider?.endpoint === 'string' ? localProvider.endpoint : '';
                if (!remoteProvider.apiKey && typeof localProvider?.apiKey === 'string' && localProvider.apiKey) {
                    remoteProvider.apiKey = localProvider.apiKey;
                }
            }
        }
        return merged;
    };

    const loadLocalConfigSafe = async () => {
        try {
            return (await ext.shared.storage?.getConfig?.()) || null;
        } catch {
            return null;
        }
    };

    const isAlternateWorker = (storedSettings, effectiveSettings) => {
        const storedUrl = stateManager.normalizeWorkerUrl(storedSettings?.workerUrl);
        if (!storedUrl) return false;
        return stateManager.normalizeWorkerUrl(effectiveSettings?.workerUrl) !== storedUrl;
    };

    // No links/groups/pinned/selected: those are homepage template leftovers the
    // gesture app never populates; the worker preserves existing values when absent.
    const buildPayload = (config, baseRevision, profileId) => ({
        version: 1,
        appId: stateManager.APP_ID,
        profileId: profileId || 'macbook',
        baseRevision,
        profile: {
            settings: {
                schema: 1,
                config: stripProviderSecrets(config)
            }
        }
    });

    const extractConfig = (state, profileId) => {
        const activeProfile = profileId || 'macbook';
        const syncedConfig = state?.profiles?.[activeProfile]?.settings?.config || state?.config;
        if (!syncedConfig || typeof syncedConfig !== 'object') {
            throw new Error('Cloud does not have Gesture config yet. Please push from source machine first.');
        }
        return normalizeConfig(syncedConfig);
    };

    const hasProfileConfig = (state, profileId) => {
        const activeProfile = profileId || 'macbook';
        return !!(state?.profiles?.[activeProfile]?.settings?.config || state?.config);
    };

    // Cả hai phía đều sửa mảng so với base (vd excludedHosts, enabledProviderIds):
    // hợp nhất bằng phép union theo thứ tự base → local → remote, khử trùng lặp,
    // thay vì giữ nguyên bản local và làm mất phần tử máy kia vừa thêm.
    const mergeArrayValues = (base, local, remote) => {
        if (sameValue(local, base)) return remote;
        if (sameValue(remote, base)) return local;
        const seen = new Set();
        const merged = [];
        for (const item of [...(Array.isArray(base) ? base : []), ...local, ...remote]) {
            const key = JSON.stringify(canonicalize(item));
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(item);
        }
        return merged;
    };

    // Merge 3 chiều theo từng khoá: khoá máy này đã sửa so với gốc chung (base) thì giữ bản máy này,
    // còn lại lấy bản trên cloud (máy kia có thể đã sửa).
    const mergeConfigs = (base, local, remote) => {
        if (!isPlainObject(local) || !isPlainObject(remote)) {
            return sameValue(local, base) ? remote : local;
        }
        const merged = {};
        for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
            const baseValue = isPlainObject(base) ? base[key] : undefined;
            if (!(key in local)) {
                if (baseValue === undefined) merged[key] = remote[key];
                continue;
            }
            if (!(key in remote)) {
                if (!sameValue(local[key], baseValue)) merged[key] = local[key];
                continue;
            }
            merged[key] =
                isPlainObject(local[key]) && isPlainObject(remote[key])
                    ? mergeConfigs(baseValue, local[key], remote[key])
                    : Array.isArray(local[key]) && Array.isArray(remote[key])
                      ? mergeArrayValues(baseValue, local[key], remote[key])
                      : sameValue(local[key], baseValue)
                        ? remote[key]
                        : local[key];
        }
        return merged;
    };

    const requestState = async (method, body, overrideSettings = {}) => {
        const storedSettings = await stateManager.loadSettings();
        const settings = {
            ...storedSettings,
            ...overrideSettings
        };
        const alternateWorker = isAlternateWorker(storedSettings, settings);
        const { endpoint, headers } = assertConfigured(settings);
        // 15s abort so a hung request cannot wedge auto-sync (autoSyncRunning) forever.
        // Timer phải sống tới khi đọc xong body: server treo giữa chừng khi trả
        // JSON sẽ treo res.json() (và autoSyncRunning) nếu hủy timer sau headers.
        const FETCH_TIMEOUT_MS = 15000;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutTimer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : 0;
        let state;
        try {
            const res = await fetch(endpoint, {
                method,
                headers,
                body: body ? JSON.stringify(body) : undefined,
                ...(controller ? { signal: controller.signal } : {})
            });

            if (res.status === 409) {
                const err = /** @type {Error & { status?: number }} */ (new Error('Revision conflict'));
                err.status = 409;
                throw err;
            }
            if (res.status === 401) {
                if (!alternateWorker) await stateManager.setAuthFailed?.(true);
                const err = /** @type {Error & { status?: number }} */ (new Error(
                    'HTTP 401 Unauthorized: Mã API Code không chính xác hoặc không trùng khớp với SYNC_API_KEY trên Cloudflare Worker.'
                ));
                err.status = 401;
                throw err;
            }
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }

            if (!alternateWorker) await stateManager.setAuthFailed?.(false);
            state = await res.json();
        } finally {
            if (timeoutTimer) clearTimeout(timeoutTimer);
        }

        // Không lưu revision tại đây: revision chỉ được persist bởi caller sau khi
        // áp dụng state vào cấu hình local thành công (markReady), nếu không một
        // lần pull lỗi giữa chừng sẽ nâng revision mà config vẫn cũ và lần push
        // sau ghi đè bản cloud chưa từng được áp dụng.
        return state;
    };

    const pullConfig = async (overrideSettings = {}) => {
        const storedSettings = await stateManager.loadSettings();
        const settings = {
            ...storedSettings,
            ...overrideSettings
        };
        const alternateWorker = isAlternateWorker(storedSettings, settings);
        const state = await requestState('GET', null, settings);
        const localConfig = await loadLocalConfigSafe();
        const config = preserveLocalApiKeys(extractConfig(state, settings.profile), localConfig);
        await (stateManager.markSkipNextConfigChange
            ? stateManager.markSkipNextConfigChange(config)
            : stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true }));
        await ext.shared.storage.saveConfig(config);
        if (!alternateWorker) {
            await stateManager.markReady(state.revision, settings.profile);
            await stateManager.saveBaseConfig(settings.profile, stripProviderSecrets(config));
        }
        return { config, state };
    };

    const bootstrapProfile = async (overrideSettings = {}) => {
        const storedSettings = await stateManager.loadSettings();
        const settings = {
            ...storedSettings,
            ...overrideSettings
        };
        const alternateWorker = isAlternateWorker(storedSettings, settings);
        const state = await requestState('GET', null, settings);

        if (hasProfileConfig(state, settings.profile)) {
            const localConfig = await loadLocalConfigSafe();
            const config = preserveLocalApiKeys(extractConfig(state, settings.profile), localConfig);
            await (stateManager.markSkipNextConfigChange
                ? stateManager.markSkipNextConfigChange(config)
                : stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true }));
            await ext.shared.storage.saveConfig(config);
            if (!alternateWorker) {
                await stateManager.markReady(state.revision, settings.profile);
                await stateManager.saveBaseConfig(settings.profile, stripProviderSecrets(config));
            }
            return { action: 'pulled', config, state };
        }

        if (!alternateWorker) {
            await stateManager.markReady(state.revision, settings.profile);
        }
        return { action: 'ready', config: null, state };
    };

    const pushConfig = async (config, overrideSettings = {}) => {
        const storedSettings = await stateManager.loadSettings();
        const settings = {
            ...storedSettings,
            ...overrideSettings
        };
        const alternateWorker = isAlternateWorker(storedSettings, settings);
        const localConfig = normalizeConfig(config);
        let pushed = localConfig;
        let state;
        let mergedWithRemote = false;
        // Up to 3 merge-retries: another machine may keep pushing between our GET and PUT.
        const MAX_MERGE_RETRIES = 3;
        let putSettings = settings;
        let putConfig = localConfig;
        for (let attempt = 0; ; attempt++) {
            try {
                state = await requestState('PUT', buildPayload(putConfig, putSettings.revision, settings.profile), putSettings);
                break;
            } catch (error) {
                if (error.status !== 409 || attempt >= MAX_MERGE_RETRIES) throw error;
                // Máy khác đã đẩy bản mới hơn: merge thay vì ghi đè mất thay đổi của máy đó.
                const latest = await requestState('GET', null, settings);
                const base = await stateManager.loadBaseConfig(settings.profile);
                if (base && hasProfileConfig(latest, settings.profile)) {
                    const merged = mergeConfigs(base, stripProviderSecrets(localConfig), stripProviderSecrets(extractConfig(latest, settings.profile)));
                    pushed = preserveLocalApiKeys(merged, localConfig);
                    mergedWithRemote = true;
                } else {
                    // Không có gốc chung để merge thì không đẩy tiếp: PUT lại với
                    // revision mới nhất sẽ ghi đè thay đổi của máy kia. Dừng và
                    // báo xung đột để người dùng pull trước khi đẩy.
                    const err = /** @type {Error & { status?: number }} */ (
                        new Error('Revision conflict without a merge base; pull from cloud before pushing')
                    );
                    err.status = 409;
                    throw err;
                }
                putConfig = pushed;
                putSettings = { ...settings, revision: latest.revision };
            }
        }
        if (mergedWithRemote && !sameValue(pushed, localConfig)) {
            await (stateManager.markSkipNextConfigChange
                ? stateManager.markSkipNextConfigChange(pushed)
                : stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true }));
            await ext.shared.storage.saveConfig(pushed);
        }
        if (!alternateWorker) {
            await stateManager.markReady(state.revision, settings.profile);
            await stateManager.saveBaseConfig(settings.profile, stripProviderSecrets(pushed));
        }
        return state;
    };

    ext.shared.cloudflareSyncApi = {
        pullConfig,
        bootstrapProfile,
        pushConfig,
        mergeConfigs
    };
})();
