// Firefox platform parity tests: background.scripts must cover every module in SW_IMPORT_PATHS
// in dependency order, load cleanly in a VM without importScripts, prewarm offline translation,
// and avoid conflicting background.service_worker alongside background.scripts.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_ROOT = path.resolve(__dirname, '..');
const REPO_PLATFORM_JSON = path.resolve(__dirname, '../../../../platforms/firefoxz/gesture/platform.json');
const REPO_FIREFOX_FILES = path.resolve(__dirname, '../../../../platforms/firefoxz/gesture/files');

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const normalizeRel = (entry) => String(entry || '').replace(/^\//, '');

const loadFirefoxConfig = () => {
    const manifestPath = path.join(APP_ROOT, 'manifest.json');
    const appManifest = fs.existsSync(manifestPath) ? readJson(manifestPath) : null;
    const isFirefoxApp = Array.isArray(appManifest?.background?.scripts);
    const platformConfig = fs.existsSync(REPO_PLATFORM_JSON) ? readJson(REPO_PLATFORM_JSON) : null;

    if (!platformConfig && !isFirefoxApp) {
        throw new Error('Cannot locate Firefox platform.json or Firefox manifest.json');
    }

    const background = isFirefoxApp ? appManifest.background : platformConfig.manifestPatch?.background || {};
    const scripts = Array.isArray(background.scripts) ? background.scripts : [];
    return { isFirefoxApp, appManifest, platformConfig, background, scripts };
};

const readFirefoxScript = (relPath, isFirefoxApp) => {
    const clean = normalizeRel(relPath);
    if (!isFirefoxApp) {
        const overridePath = path.join(REPO_FIREFOX_FILES, clean);
        if (fs.existsSync(overridePath)) {
            return fs.readFileSync(overridePath, 'utf8');
        }
    }
    return fs.readFileSync(path.join(APP_ROOT, clean), 'utf8');
};

const readSwImportPaths = () => {
    const ext = {};
    const sandbox = { GestureExtension: ext };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(APP_ROOT, 'background/imports.js'), 'utf8'), sandbox, {
        filename: 'background/imports.js'
    });
    return Array.from(ext.background?.SW_IMPORT_PATHS || [], normalizeRel);
};

const createBackgroundSandbox = () => {
    const storageMemory = {};
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        AbortController,
        Uint8Array,
        ArrayBuffer,
        FormData: typeof FormData === 'function' ? FormData : class {},
        btoa: globalThis.btoa,
        atob: globalThis.atob,
        crypto: globalThis.crypto,
        queueMicrotask: globalThis.queueMicrotask,
        fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }),
        chrome: {
            runtime: {
                id: 'gesture-extension@quanghy.hub',
                getURL: (p) => `moz-extension://test/${normalizeRel(p)}`,
                lastError: null,
                onMessage: { addListener() {}, removeListener() {} },
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                onChanged: { addListener() {}, removeListener() {} },
                local: {
                    get: (keys, callback) => {
                        const list = Array.isArray(keys) ? keys : [keys];
                        const res = {};
                        list.forEach((k) => {
                            if (Object.prototype.hasOwnProperty.call(storageMemory, k)) res[k] = storageMemory[k];
                        });
                        if (typeof callback === 'function') callback(res);
                        return Promise.resolve(res);
                    },
                    set: (payload, callback) => {
                        Object.assign(storageMemory, payload);
                        if (typeof callback === 'function') callback();
                        return Promise.resolve();
                    },
                    remove: (keys, callback) => {
                        (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete storageMemory[k]);
                        if (typeof callback === 'function') callback();
                        return Promise.resolve();
                    }
                }
            },
            i18n: { detectLanguage: async () => ({ isReliable: false, languages: [] }) },
            tabs: { create: async () => ({ id: 1 }), remove: async () => {}, sendMessage: async () => {} },
            downloads: { download: async () => 1 }
        }
    };
    // Intentionally NO importScripts and NO preloaded lang-detect.js: Firefox MV3 background scripts
    // run as classic scripts listed in manifest.background.scripts.
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    return sandbox;
};

module.exports = async ({ runTest, assert }) => {
    const firefox = loadFirefoxConfig();
    const swImportPaths = readSwImportPaths();

    await runTest('firefox parity: background.scripts includes every SW_IMPORT_PATHS module in dependency order', () => {
        assert.ok(firefox.scripts.length > 0, 'Firefox background.scripts must be a non-empty array');
        if (firefox.isFirefoxApp && firefox.platformConfig) {
            assert.deepEqual(
                firefox.scripts,
                firefox.platformConfig.manifestPatch.background.scripts,
                'built Firefox manifest background.scripts must match platforms/firefoxz/gesture/platform.json'
            );
        }

        const scriptList = firefox.scripts.map(normalizeRel);
        const requiredExplicit = [
            'shared/lang-detect.js',
            'shared/foundation-kit/index.global.js',
            'shared/url-kit/index.global.js',
            'shared/offscreen-runtime/index.global.js'
        ];
        for (const req of requiredExplicit) {
            assert.ok(scriptList.includes(req), `Firefox background.scripts missing required module: ${req}`);
        }

        const missing = swImportPaths.filter((rel) => !scriptList.includes(rel));
        assert.deepEqual(missing, [], `Firefox background.scripts is missing SW_IMPORT_PATHS entries: ${missing.join(', ')}`);

        const nsIndex = scriptList.indexOf('shared/namespace.js');
        const importsIndex = scriptList.indexOf('background/imports.js');
        const swIndex = scriptList.indexOf('background/service-worker.js');
        assert.ok(nsIndex >= 0 && importsIndex > nsIndex, 'namespace.js must precede background/imports.js');
        assert.equal(swIndex, scriptList.length - 1, 'background/service-worker.js must be loaded last');

        let prevIndex = -1;
        for (const rel of swImportPaths) {
            const idx = scriptList.indexOf(rel);
            assert.ok(idx > prevIndex, `Firefox background.scripts order mismatch around ${rel}`);
            prevIndex = idx;
        }
    });

    await runTest('firefox parity: all background.scripts initialize cleanly in VM without importScripts', () => {
        const sandbox = createBackgroundSandbox();
        for (const scriptPath of firefox.scripts) {
            const code = readFirefoxScript(scriptPath, firefox.isFirefoxApp);
            vm.runInContext(code, sandbox, { filename: scriptPath });
        }
        const bg = sandbox.GestureExtension?.background;
        assert.ok(bg?.translateUtils, 'translateUtils must initialize');
        assert.ok(bg?.translateGoogle, 'translateGoogle must initialize');
        assert.ok(bg?.translateProviders, 'translateProviders must initialize');
        assert.ok(bg?.translateApi, 'translateApi must initialize');
        assert.ok(bg?.apiServiceRegistry, 'apiServiceRegistry must initialize');
        assert.ok(bg?.messageHandlers, 'messageHandlers must initialize');
    });

    await runTest('firefox parity: background/service-worker.js calls offlineTranslation.prewarm on startup', () => {
        let prewarmCalls = 0;
        const sandbox = createBackgroundSandbox();
        sandbox.GestureExtension = {
            shared: {
                config: { STORAGE_KEY: 'gesture_extension_config_v1' },
                storage: { getConfig: async () => ({}) },
                cloudflareSync: {
                    consumeSkipNextConfigChange: async () => false,
                    scheduleAutoSync: async () => {}
                }
            },
            background: {
                messageHandlers: {},
                offlineTranslation: {
                    prewarm: async () => {
                        prewarmCalls += 1;
                        return true;
                    }
                }
            }
        };
        const code = readFirefoxScript('background/service-worker.js', firefox.isFirefoxApp);
        vm.runInContext(code, sandbox, { filename: 'background/service-worker.js' });
        assert.equal(prewarmCalls, 1, 'Firefox service-worker.js must invoke offlineTranslation.prewarm() on startup');
    });

    await runTest('firefox parity: background does not declare conflicting service_worker alongside scripts', () => {
        assert.equal(
            firefox.background.service_worker,
            undefined,
            'Firefox MV3 background using scripts must not declare a conflicting service_worker field'
        );
        if (firefox.platformConfig?.manifestPatch?.background) {
            assert.equal(
                firefox.platformConfig.manifestPatch.background.service_worker,
                undefined,
                'platforms/firefoxz/gesture/platform.json must omit background.service_worker'
            );
        }
    });
};
