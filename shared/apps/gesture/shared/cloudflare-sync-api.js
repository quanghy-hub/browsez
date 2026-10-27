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

    const buildPayload = (config, baseRevision, profileId) => ({
        version: 1,
        appId: stateManager.APP_ID,
        profileId: profileId || 'macbook',
        baseRevision,
        links: [],
        groups: { list: [] },
        profile: {
            settings: {
                schema: 1,
                config: normalizeConfig(config)
            },
            pinned: [],
            selected: ''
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

    const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
    const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);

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
        const settings = {
            ...(await stateManager.loadSettings()),
            ...overrideSettings
        };
        const { endpoint, headers } = assertConfigured(settings);
        const res = await fetch(endpoint, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined
        });

        if (res.status === 409) {
            const err = new Error('Revision conflict');
            err.status = 409;
            throw err;
        }
        if (res.status === 401) {
            const err = new Error(
                'HTTP 401 Unauthorized: Mã API Code không chính xác hoặc không trùng khớp với SYNC_API_KEY trên Cloudflare Worker.'
            );
            err.status = 401;
            throw err;
        }
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }

        const state = await res.json();
        if (Number.isSafeInteger(state?.revision)) {
            await stateManager.saveRevision(state.revision);
        }
        return state;
    };

    const verify = async (overrideSettings = {}) => requestState('GET', null, overrideSettings);

    const pullConfig = async (overrideSettings = {}) => {
        const settings = {
            ...(await stateManager.loadSettings()),
            ...overrideSettings
        };
        const state = await requestState('GET', null, settings);
        const config = extractConfig(state, settings.profile);
        await stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true });
        await ext.shared.storage.saveConfig(config);
        await stateManager.markReady(state.revision, settings.profile);
        await stateManager.saveBaseConfig(settings.profile, config);
        return { config, state };
    };

    const bootstrapProfile = async (overrideSettings = {}) => {
        const settings = {
            ...(await stateManager.loadSettings()),
            ...overrideSettings
        };
        const state = await requestState('GET', null, settings);

        if (hasProfileConfig(state, settings.profile)) {
            const config = extractConfig(state, settings.profile);
            await stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true });
            await ext.shared.storage.saveConfig(config);
            await stateManager.markReady(state.revision, settings.profile);
            await stateManager.saveBaseConfig(settings.profile, config);
            return { action: 'pulled', config, state };
        }

        await stateManager.markReady(state.revision, settings.profile);
        return { action: 'ready', config: null, state };
    };

    const pushConfig = async (config, overrideSettings = {}) => {
        const settings = {
            ...(await stateManager.loadSettings()),
            ...overrideSettings
        };
        const localConfig = normalizeConfig(config);
        let pushed = localConfig;
        let state;
        try {
            state = await requestState('PUT', buildPayload(localConfig, settings.revision, settings.profile), settings);
        } catch (error) {
            if (error.status !== 409) throw error;
            // Máy khác đã đẩy bản mới hơn: merge thay vì ghi đè mất thay đổi của máy đó.
            const latest = await requestState('GET', null, settings);
            const base = await stateManager.loadBaseConfig(settings.profile);
            if (base && hasProfileConfig(latest, settings.profile)) {
                pushed = normalizeConfig(mergeConfigs(base, localConfig, extractConfig(latest, settings.profile)));
            }
            state = await requestState('PUT', buildPayload(pushed, latest.revision, settings.profile), {
                ...settings,
                revision: latest.revision
            });
            if (!sameValue(pushed, localConfig)) {
                await stateManager.setLocal({ [stateManager.KEYS.skipNextConfigChange]: true });
                await ext.shared.storage.saveConfig(pushed);
            }
        }
        await stateManager.markReady(state.revision, settings.profile);
        await stateManager.saveBaseConfig(settings.profile, pushed);
        return state;
    };

    ext.shared.cloudflareSyncApi = {
        verify,
        pullConfig,
        bootstrapProfile,
        pushConfig,
        mergeConfigs
    };
})();
