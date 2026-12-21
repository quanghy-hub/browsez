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

    const stripProviderApiKeys = (config) => {
        const clean = normalizeConfig(config);
        for (const service of ['translate', 'ocr']) {
            const providers = clean.apiServices?.[service]?.providers;
            if (!isPlainObject(providers)) continue;
            for (const provider of Object.values(providers)) {
                if (isPlainObject(provider)) {
                    provider.apiKey = '';
                }
            }
        }
        return clean;
    };

    const preserveLocalApiKeys = (remoteConfig, localConfig) => {
        const merged = normalizeConfig(remoteConfig);
        for (const service of ['translate', 'ocr']) {
            const remoteProviders = merged.apiServices?.[service]?.providers;
            const localProviders = localConfig?.apiServices?.[service]?.providers;
            if (!isPlainObject(remoteProviders) || !isPlainObject(localProviders)) continue;
            for (const [providerId, remoteProvider] of Object.entries(remoteProviders)) {
                if (!isPlainObject(remoteProvider) || remoteProvider.apiKey) continue;
                const localKey = localProviders[providerId]?.apiKey;
                if (typeof localKey === 'string' && localKey) {
                    remoteProvider.apiKey = localKey;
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
                config: stripProviderApiKeys(config)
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

    // Merge 3 chiều theo từng khoá: khoá máy này đã sửa so với gốc chung (base) thì giữ bản máy này,
    // còn lại lấy bản trên cloud (máy kia có thể đã sửa). Mảng coi là một giá trị nguyên khối.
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
        const FETCH_TIMEOUT_MS = 15000;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutTimer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : 0;
        let res;
        try {
            res = await fetch(endpoint, {
                method,
                headers,
                body: body ? JSON.stringify(body) : undefined,
                ...(controller ? { signal: controller.signal } : {})
            });
        } finally {
            if (timeoutTimer) clearTimeout(timeoutTimer);
        }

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
        const state = await res.json();
        if (!alternateWorker && Number.isSafeInteger(state?.revision)) {
            await stateManager.saveRevision(state.revision);
        }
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
        await stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true });
        await ext.shared.storage.saveConfig(config);
        if (!alternateWorker) {
            await stateManager.markReady(state.revision, settings.profile);
            await stateManager.saveBaseConfig(settings.profile, stripProviderApiKeys(config));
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
            await stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true });
            await ext.shared.storage.saveConfig(config);
            if (!alternateWorker) {
                await stateManager.markReady(state.revision, settings.profile);
                await stateManager.saveBaseConfig(settings.profile, stripProviderApiKeys(config));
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
                    const merged = mergeConfigs(base, stripProviderApiKeys(localConfig), stripProviderApiKeys(extractConfig(latest, settings.profile)));
                    pushed = preserveLocalApiKeys(merged, localConfig);
                    mergedWithRemote = true;
                } else {
                    pushed = putConfig;
                }
                putConfig = pushed;
                putSettings = { ...settings, revision: latest.revision };
            }
        }
        if (mergedWithRemote && !sameValue(pushed, localConfig)) {
            await stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true });
            await ext.shared.storage.saveConfig(pushed);
        }
        if (!alternateWorker) {
            await stateManager.markReady(state.revision, settings.profile);
            await stateManager.saveBaseConfig(settings.profile, stripProviderApiKeys(pushed));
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
