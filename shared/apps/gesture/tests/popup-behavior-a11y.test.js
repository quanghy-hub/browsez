// Track B behaviour & a11y regression tests: form labeling, offline/backup UX,
// field-map defaults & numeric 0, provider enabled preservation, popup save queue
// & error surfacing & focus refresh race, sync panel init/switch races, panel reorder
// drag guards & pointer capture, mobile CSS sizing, and light-mode hover contrast.
const fs = require('fs');
const path = require('path');
const { createSandbox, load, flush, FakeElement } = require('./content-helpers.js');

const ROOT = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

const createDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const readMobilePopupCss = () => {
    const builtPath = path.join(ROOT, 'ui/popup/popup-mobile.css');
    if (fs.existsSync(builtPath)) return fs.readFileSync(builtPath, 'utf8');
    const sourcePath = path.resolve(__dirname, '../../../../platforms/mobile/gesture/files/ui/popup/popup-mobile.css');
    if (fs.existsSync(sourcePath)) return fs.readFileSync(sourcePath, 'utf8');
    return null;
};

const makeControl = (tag = 'input', extra = {}) => {
    const el = new FakeElement(tag);
    el.value = '';
    el.checked = false;
    el.disabled = false;
    el.defaultChecked = false;
    Object.assign(el, extra);
    return el;
};

const makePopupUtils = (doc) => ({
    safeGetElementById: (id) => doc.getElementById(id),
    fillProviderOptions: () => {},
    getHostFromUrl: (url) => {
        try {
            return new URL(url).host;
        } catch {
            return null;
        }
    }
});

const collectSubtree = (root) => {
    const out = [];
    const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        out.push(node);
        for (const child of node.children || []) visit(child);
    };
    visit(root);
    return out;
};

const loadConfigModules = (sandbox) => {
    load(sandbox, 'shared/api-services.js');
    load(sandbox, 'shared/config-utils.js');
    load(sandbox, 'shared/config-schema.js');
    load(sandbox, 'shared/config-normalize.js');
    load(sandbox, 'shared/config.js');
    return sandbox.GestureExtension.shared.config;
};

const createPopupSandbox = ({ saveImpl, getConfigImpl, onRegister } = {}) => {
    const sandbox = createSandbox();
    class FakeInputElement extends FakeElement {}
    class FakeTextAreaElement extends FakeElement {}
    sandbox.navigator = { userAgent: 'Node.js test' };
    sandbox.HTMLInputElement = FakeInputElement;
    sandbox.HTMLTextAreaElement = FakeTextAreaElement;

    const timers = [];
    let nextTimerId = 1;
    sandbox.setTimeout = (fn, delay) => {
        const entry = { id: nextTimerId++, fn, delay, cleared: false };
        timers.push(entry);
        return entry.id;
    };
    sandbox.clearTimeout = (id) => {
        const entry = timers.find((t) => t.id === id);
        if (entry) entry.cleared = true;
    };
    const runPendingTimers = () => {
        const active = timers.filter((t) => !t.cleared);
        for (const entry of active) {
            entry.cleared = true;
            entry.fn();
        }
    };

    const storageListeners = [];
    sandbox.chrome = {
        tabs: { query: (_q, cb) => cb([{ url: 'https://example.com/page' }]) },
        storage: {
            onChanged: {
                addListener: (fn) => storageListeners.push(fn)
            }
        }
    };

    const popupRoot = new FakeElement('main');
    popupRoot.classList.add('popup');
    const backupStatus = new FakeElement('p');
    backupStatus.id = 'backup-status';
    backupStatus.setAttribute('role', 'status');
    backupStatus.setAttribute('aria-live', 'polite');
    popupRoot.appendChild(backupStatus);
    sandbox.document.body.appendChild(popupRoot);
    sandbox.document.byId.set('backup-status', backupStatus);

    const ext = sandbox.GestureExtension;
    ext.ui = {};
    ext.shared.apiServices = { TRANSLATE_PROVIDER_OPTIONS: [], OCR_PROVIDER_OPTIONS: [] };
    ext.shared.storage = { getConfig: getConfigImpl || (async () => ({ marker: 'initial' })) };
    ext.shared.config = { STORAGE_KEY: 'gesture-config', normalizeConfig: (c) => c };
    ext.shared.cloudflareSync = { loadSettings: async () => ({}) };
    ext.ui.popupUtils = makePopupUtils(sandbox.document);
    ext.ui.popupFieldMap = { FIELD_MAP: [] };
    ext.ui.popupSyncPanel = {
        initSyncPanel: () => ({ renderSyncSettings: () => {}, loadBackupStatus: async () => {} })
    };
    ext.ui.popupPanelReorder = { initPanelReorder: () => ({ applyPanelOrder: () => {} }) };
    ext.ui.popupElements = { popupRoot, panelCards: [], dragHandles: [] };
    ext.ui.popupRender = { render: () => {} };
    ext.ui.popupSave = { save: saveImpl || (async (c) => c) };
    let capturedAppState = null;
    ext.ui.popupEvents = {
        registerAll: (_els, appState) => {
            capturedAppState = appState;
            if (onRegister) onRegister(appState);
        }
    };

    load(sandbox, 'ui/popup/popup.js');
    return {
        sandbox,
        popupRoot,
        backupStatus,
        FakeInputElement,
        runPendingTimers,
        emitStorageChange: (newValue) => {
            for (const fn of storageListeners) {
                fn({ 'gesture-config': { newValue } }, 'local');
            }
        },
        getAppState: () => capturedAppState
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('popup shell: every form control has an accessible name', () => {
        const html = read('ui/popup/popup-shell.html').replace(/<!--[\s\S]*?-->/g, '');
        const labelFors = new Set([...html.matchAll(/<label\b[^>]*\bfor="([^"]+)"[^>]*>/gi)].map((m) => m[1]));
        let labelDepth = 0;
        const unlabeled = [];
        const tagRe = /<\/?(?:label|input|select|textarea)\b[^>]*>/gi;
        for (const match of html.matchAll(tagRe)) {
            const tag = match[0];
            const lower = tag.toLowerCase();
            if (lower.startsWith('</label')) {
                labelDepth = Math.max(0, labelDepth - 1);
                continue;
            }
            if (lower.startsWith('</')) continue;
            if (lower.startsWith('<label')) {
                labelDepth++;
                continue;
            }
            const kind = lower.match(/^<(input|select|textarea)\b/)[1];
            const typeMatch = tag.match(/\btype="([^"]*)"/i);
            if (kind === 'input' && typeMatch && typeMatch[1].toLowerCase() === 'hidden') continue;
            const idMatch = tag.match(/\bid="([^"]+)"/i);
            const id = idMatch ? idMatch[1] : '(no id)';
            const hasFor = Boolean(idMatch && labelFors.has(idMatch[1]));
            const hasAriaLabel = /\baria-label="[^"]*\S[^"]*"/i.test(tag);
            const hasAriaLabelledBy = /\baria-labelledby="[^"]*\S[^"]*"/i.test(tag);
            const wrapped = labelDepth > 0;
            if (!hasFor && !hasAriaLabel && !hasAriaLabelledBy && !wrapped) {
                unlabeled.push(`${kind}#${id}`);
            }
        }
        assert.equal(unlabeled.length, 0, `${unlabeled.length} unlabeled form controls: ${unlabeled.join(', ')}`);
    });

    await runTest('popup offline buttons: disable immediately during flight and surface errors', async () => {
        const sandbox = createSandbox();
        sandbox.chrome = { runtime: { onMessage: { addListener: () => {} } } };
        const downloadDeferred = createDeferred();
        const removeDeferred = createDeferred();
        sandbox.GestureExtension.ui = { popupUtils: makePopupUtils(sandbox.document), popupRender: { syncFeatureCards: () => {} } };
        sandbox.GestureExtension.shared.messaging = {
            sendRuntimeMessage: (type) => {
                if (type === 'gesture-ext/offline-status') return Promise.resolve({ status: { installed: true } });
                if (type === 'gesture-ext/offline-download') return downloadDeferred.promise;
                if (type === 'gesture-ext/offline-remove') return removeDeferred.promise;
                return Promise.resolve({});
            }
        };
        load(sandbox, 'ui/popup/popup-events.js');

        const statusEl = new FakeElement('div');
        statusEl.textContent = '—';
        const downloadBtn = makeControl('button');
        const removeBtn = makeControl('button');
        const els = {
            closeButton: makeControl('button'),
            panelHeaderTriggers: [],
            quickSearchProviderInputs: {},
            offlineTranslateStatus: statusEl,
            offlineDownloadBtn: downloadBtn,
            offlineRemoveBtn: removeBtn
        };
        sandbox.GestureExtension.ui.popupEvents.registerAll(els, { activeHost: null, render: () => {}, scheduleAutoSave: () => {} }, {});
        await flush();

        downloadBtn.emit('click', {});
        assert.equal(downloadBtn.disabled, true, 'download button disables immediately while downloading');
        assert.equal(removeBtn.disabled, true, 'remove button disables while download is in flight');
        downloadDeferred.reject(new Error('Network down'));
        await flush();
        assert.match(statusEl.textContent, /lỗi|error|network down/i, 'download rejection surfaces error text');

        statusEl.textContent = 'Model sẵn sàng';
        removeBtn.disabled = false;
        downloadBtn.disabled = false;
        removeBtn.emit('click', {});
        assert.equal(removeBtn.disabled, true, 'remove button disables immediately while removing');
        assert.equal(downloadBtn.disabled, true, 'download button disables while remove is in flight');
        removeDeferred.reject(new Error('Remove failed'));
        await flush();
        assert.match(statusEl.textContent, /lỗi|error|remove failed/i, 'remove rejection surfaces error text');
    });

    await runTest('popup sync panel: loadBackupStatus safely handles missing #backup-status element', async () => {
        const sandbox = createSandbox();
        const cfg = loadConfigModules(sandbox);
        sandbox.GestureExtension.ui = { popupUtils: makePopupUtils(sandbox.document) };
        sandbox.GestureExtension.shared.storage = {
            getLocal: async () => ({ status: 'Push succeeded', statusType: 'ok' }),
            setLocal: async () => {}
        };
        sandbox.GestureExtension.shared.cloudflareSync = {
            KEYS: { status: 'status', statusType: 'statusType' },
            DEFAULT_WORKER_URL: 'https://worker.test'
        };
        load(sandbox, 'ui/popup/popup-sync-panel.js');
        const panel = sandbox.GestureExtension.ui.popupSyncPanel.initSyncPanel({
            getConfig: () => cfg.deepClone(cfg.DEFAULT_CONFIG),
            setConfig: () => {},
            render: () => {},
            getPendingSave: () => null
        });
        await assert.doesNotReject(() => panel.loadBackupStatus());
    });

    await runTest('popup field map: numeric 0 (ttsDuckPercent) renders as 0', () => {
        const sandbox = createSandbox();
        loadConfigModules(sandbox);
        sandbox.GestureExtension.ui = {};
        load(sandbox, 'ui/popup/popup-field-map.js');
        const { FIELD_MAP, renderFields } = sandbox.GestureExtension.ui.popupFieldMap;

        const duckEl = makeControl('input');
        renderFields(FIELD_MAP, { 'youtube-subtitles-tts-duck': duckEl }, { youtubeSubtitles: { ttsDuckPercent: 0 } });
        assert.equal(String(duckEl.value), '0', 'ttsDuckPercent = 0 must not snap back to fallback 30');
    });

    await runTest('popup field map: apiServices.translate.fallbackEnabled fallback matches config-schema.js', () => {
        const sandbox = createSandbox();
        const cfg = loadConfigModules(sandbox);
        sandbox.GestureExtension.ui = {};
        load(sandbox, 'ui/popup/popup-field-map.js');
        const { FIELD_MAP, renderFields } = sandbox.GestureExtension.ui.popupFieldMap;

        const fallbackEntry = FIELD_MAP.find((entry) => entry.elementId === 'api-translate-fallback-enabled');
        assert.ok(fallbackEntry, 'api-translate-fallback-enabled field map entry exists');
        assert.equal(
            fallbackEntry.fallback,
            cfg.DEFAULT_CONFIG.apiServices.translate.fallbackEnabled,
            'FIELD_MAP fallback matches config-schema.js'
        );
        const fallbackEl = makeControl('input');
        renderFields(FIELD_MAP, { 'api-translate-fallback-enabled': fallbackEl }, { apiServices: { translate: {} } });
        assert.equal(fallbackEl.checked, true, 'missing translate.fallbackEnabled renders checked (default true)');
    });

    await runTest('popup save: preserves explicitly disabled translate/OCR providers', async () => {
        const sandbox = createSandbox();
        const cfg = loadConfigModules(sandbox);
        sandbox.GestureExtension.ui = {};
        load(sandbox, 'ui/popup/popup-field-map.js');
        load(sandbox, 'ui/popup/popup-save.js');

        const config = cfg.deepClone(cfg.DEFAULT_CONFIG);
        config.apiServices.translate.activeProvider = 'google';
        config.apiServices.translate.fallbackProvider = 'deepl';
        config.apiServices.translate.fallbackEnabled = false;
        config.apiServices.translate.providers.deepl.enabled = false;
        config.apiServices.ocr.activeProvider = 'ocrspace';
        config.apiServices.ocr.fallbackProvider = 'ocrspace-alt';
        config.apiServices.ocr.fallbackEnabled = false;
        config.apiServices.ocr.providers['ocrspace-alt'].enabled = false;

        const els = {
            gPlatform: makeControl('select', { value: 'desktop' }),
            featureGesturesEnabled: makeControl('input', { checked: true }),
            gLpEnabled: makeControl('input', { checked: true }),
            gLpMode: makeControl('select', { value: 'bg' }),
            gLpMs: makeControl('input', { value: '500' }),
            gCloseTabEnabled: makeControl('input', { checked: false }),
            gCloseTabMs: makeControl('input', { value: '150' }),
            gRcEnabled: makeControl('input', { checked: true }),
            gRcMode: makeControl('select', { value: 'fg' }),
            gPagerEnabled: makeControl('input', { checked: true }),
            gPagerHops: makeControl('input', { value: '3' }),
            gEdgeEnabled: makeControl('input', { checked: false }),
            gEdgeSide: makeControl('select', { value: 'both' }),
            gEdgeWidth: makeControl('input', { value: '40' }),
            gEdgeSpeed: makeControl('input', { value: '3' }),
            hostBlacklistToggle: makeControl('input', { checked: false }),
            gestureBlockHostToggle: makeControl('input', { checked: false }),
            videoFloatingBackgroundSeekBlocked: makeControl('input', { checked: false }),
            apiTranslateProvider: makeControl('select', { value: 'google' }),
            apiTranslateApiKey: makeControl('input', { value: '' }),
            apiTranslateFallbackProvider: makeControl('select', { value: 'deepl' }),
            apiTranslateFallbackApiKey: makeControl('input', { value: '' }),
            apiOcrProvider: makeControl('select', { value: 'ocrspace' }),
            apiOcrApiKey: makeControl('input', { value: '' }),
            apiOcrFallbackProvider: makeControl('select', { value: 'ocrspace-alt' }),
            apiOcrFallbackApiKey: makeControl('input', { value: '' }),
            quickSearchProviderIds: [],
            quickSearchProviderInputs: {},
            featureForumEnabled: null
        };
        let persisted = null;
        const storage = {
            saveConfig: async (next) => {
                persisted = next;
                return next;
            }
        };
        await sandbox.GestureExtension.ui.popupSave.save(config, 'example.com', els, storage, [], {});
        assert.equal(
            persisted.apiServices.translate.providers.deepl.enabled,
            false,
            'disabled translate fallback provider must stay disabled on unrelated save'
        );
        assert.equal(
            persisted.apiServices.ocr.providers['ocrspace-alt'].enabled,
            false,
            'disabled OCR fallback provider must stay disabled on unrelated save'
        );
    });

    await runTest('popup.js: follow-up save queues instead of dropping edits while a save is in flight', async () => {
        const firstSave = createDeferred();
        let saveCalls = 0;
        const { runPendingTimers, getAppState } = createPopupSandbox({
            saveImpl: (config) => {
                saveCalls++;
                if (saveCalls === 1) return firstSave.promise;
                return Promise.resolve(config);
            }
        });
        await flush();
        await flush();

        const appState = getAppState();
        appState.scheduleAutoSave();
        runPendingTimers();
        assert.equal(saveCalls, 1, 'first save started');

        appState.scheduleAutoSave();
        runPendingTimers();

        firstSave.resolve({ marker: 'first-done' });
        await flush();
        await flush();
        runPendingTimers();
        await flush();
        await flush();
        assert.equal(saveCalls, 2, 'second edit must trigger a follow-up save after the first resolves');
    });

    await runTest('popup.js: rejected save surfaces an error message in the UI', async () => {
        const { sandbox, popupRoot, runPendingTimers, getAppState } = createPopupSandbox({
            saveImpl: () => Promise.reject(new Error('Quota exceeded'))
        });
        await flush();
        await flush();

        getAppState().scheduleAutoSave();
        runPendingTimers();
        await flush();
        await flush();

        const candidates = [
            ...collectSubtree(popupRoot),
            ...collectSubtree(sandbox.document.body),
            ...sandbox.document.byId.values()
        ];
        const alertNode = [...new Set(candidates)].find(
            (el) =>
                (el.getAttribute?.('role') === 'alert' ||
                    Boolean(el.getAttribute?.('aria-live')) ||
                    /status|toast|error/i.test(el.id || '')) &&
                /fail|error|lỗi|quota/i.test(el.textContent || '')
        );
        assert.ok(alertNode, 'save failure must surface a visible alert/status message, not only console.error');
    });

    await runTest('popup.js: external storage change refreshes config after save when a checkbox has focus', async () => {
        const inFlightSave = createDeferred();
        let latestStored = { marker: 'initial' };
        const { sandbox, popupRoot, FakeInputElement, runPendingTimers, emitStorageChange, getAppState } = createPopupSandbox({
            getConfigImpl: async () => latestStored,
            saveImpl: () => inFlightSave.promise
        });
        await flush();
        await flush();

        const checkbox = new FakeInputElement('input');
        checkbox.type = 'checkbox';
        popupRoot.appendChild(checkbox);
        sandbox.document.activeElement = checkbox;

        getAppState().scheduleAutoSave();
        runPendingTimers();

        latestStored = { marker: 'from-cloud' };
        emitStorageChange(latestStored);

        inFlightSave.resolve({ marker: 'stale-save' });
        await flush();
        await flush();
        assert.equal(
            getAppState().config.marker,
            'from-cloud',
            'focused non-typing checkbox must not leave appState.config stale after external update'
        );
    });

    await runTest('popup sync panel: Push before init finishes (config null) refuses to upload DEFAULT_CONFIG', async () => {
        const sandbox = createSandbox();
        loadConfigModules(sandbox);
        const pushBtn = makeControl('button');
        const statusEl = new FakeElement('p');
        sandbox.document.byId.set('backup-worker-url', makeControl('input', { value: 'https://worker.test' }));
        sandbox.document.byId.set('backup-api-code', makeControl('input', { value: 'secret' }));
        sandbox.document.byId.set('profile-macbook', makeControl('input', { type: 'radio', checked: true, defaultChecked: true }));
        sandbox.document.byId.set('profile-mobile', makeControl('input', { type: 'radio', checked: false }));
        sandbox.document.byId.set('backup-verify', makeControl('button'));
        sandbox.document.byId.set('backup-push', pushBtn);
        sandbox.document.byId.set('backup-pull', makeControl('button'));
        sandbox.document.byId.set('backup-status', statusEl);

        const pushed = [];
        sandbox.GestureExtension.ui = { popupUtils: makePopupUtils(sandbox.document) };
        sandbox.GestureExtension.shared.storage = {
            getLocal: async () => ({}),
            setLocal: async () => {}
        };
        sandbox.GestureExtension.shared.cloudflareSync = {
            KEYS: { status: 'status', statusType: 'statusType' },
            DEFAULT_WORKER_URL: 'https://worker.test',
            pushConfig: async (payload) => {
                pushed.push(payload);
                return { revision: 1 };
            }
        };
        load(sandbox, 'ui/popup/popup-sync-panel.js');
        sandbox.GestureExtension.ui.popupSyncPanel.initSyncPanel({
            getConfig: () => null,
            setConfig: () => {},
            render: () => {},
            getPendingSave: () => null
        });

        pushBtn.emit('click', {});
        await flush();
        assert.equal(pushed.length, 0, 'Push must not upload DEFAULT_CONFIG when popup config is still null');
        assert.equal(pushBtn.disabled, false, 'Push button is re-enabled after guard');
    });

    await runTest('popup sync panel: switchProfile disables radios or serializes concurrent switches', async () => {
        const sandbox = createSandbox();
        const cfg = loadConfigModules(sandbox);
        const macRadio = makeControl('input', { type: 'radio', checked: true, defaultChecked: true });
        const mobileRadio = makeControl('input', { type: 'radio', checked: false });
        sandbox.document.byId.set('backup-worker-url', makeControl('input', { value: 'https://worker.test' }));
        sandbox.document.byId.set('backup-api-code', makeControl('input', { value: 'secret' }));
        sandbox.document.byId.set('profile-macbook', macRadio);
        sandbox.document.byId.set('profile-mobile', mobileRadio);
        sandbox.document.byId.set('backup-verify', makeControl('button'));
        sandbox.document.byId.set('backup-push', makeControl('button'));
        sandbox.document.byId.set('backup-pull', makeControl('button'));
        sandbox.document.byId.set('backup-status', new FakeElement('p'));

        let activeLoads = 0;
        let maxActiveLoads = 0;
        const pendingLoads = [];
        let storedProfile = 'macbook';
        sandbox.GestureExtension.ui = { popupUtils: makePopupUtils(sandbox.document) };
        sandbox.GestureExtension.shared.storage = {
            getLocal: async () => ({ gestureSyncProfiles: {} }),
            setLocal: async () => {},
            saveConfig: async (next) => next
        };
        sandbox.GestureExtension.shared.cloudflareSync = {
            KEYS: { status: 'status', statusType: 'statusType' },
            DEFAULT_WORKER_URL: 'https://worker.test',
            loadSettings: () => {
                activeLoads++;
                maxActiveLoads = Math.max(maxActiveLoads, activeLoads);
                const d = createDeferred();
                pendingLoads.push({ d, profile: storedProfile });
                return d.promise.finally(() => {
                    activeLoads--;
                });
            },
            saveSettings: async (patch) => {
                if (patch.profile) storedProfile = patch.profile;
                return { workerUrl: 'https://worker.test', apiCode: 'secret', profile: storedProfile };
            }
        };
        load(sandbox, 'ui/popup/popup-sync-panel.js');
        sandbox.GestureExtension.ui.popupSyncPanel.initSyncPanel({
            getConfig: () => cfg.deepClone(cfg.DEFAULT_CONFIG),
            setConfig: () => {},
            render: () => {},
            getPendingSave: () => null
        });

        mobileRadio.checked = true;
        macRadio.checked = false;
        mobileRadio.emit('change', {});
        const radiosDisabled = macRadio.disabled === true && mobileRadio.disabled === true;

        macRadio.checked = true;
        mobileRadio.checked = false;
        macRadio.emit('change', {});
        await flush();

        while (pendingLoads.length > 0) {
            const next = pendingLoads.shift();
            next.d.resolve({ workerUrl: 'https://worker.test', apiCode: 'secret', profile: next.profile });
            await flush();
        }
        assert.ok(
            radiosDisabled || maxActiveLoads === 1,
            `switchProfile must disable radios or serialize switches (radiosDisabled=${radiosDisabled}, maxActiveLoads=${maxActiveLoads})`
        );
        assert.equal(macRadio.disabled, false, 'radios re-enabled after switch finishes');
        assert.equal(mobileRadio.disabled, false, 'radios re-enabled after switch finishes');
    });

    await runTest('popup panel reorder: no-op pointerup and dragend do not call scheduleAutoSave', () => {
        const sandbox = createSandbox();
        sandbox.GestureExtension.shared.config = { DEFAULT_POPUP_PANEL_ORDER: ['a', 'b'] };
        load(sandbox, 'ui/popup/popup-panel-reorder.js');

        const root = new FakeElement('main');
        const cards = ['a', 'b'].map((panelId) => {
            const card = new FakeElement('section');
            card.dataset = { panelId };
            card.classList.add('card');
            return card;
        });
        cards.forEach((card) => root.appendChild(card));
        root.querySelectorAll = (selector) => (selector === '.card[data-panel-id]' ? [...root.children] : []);

        const handles = cards.map((card) => {
            const handle = new FakeElement('button');
            handle.closest = () => card;
            return handle;
        });

        let saves = 0;
        sandbox.GestureExtension.ui.popupPanelReorder.initPanelReorder({
            popupRoot: root,
            panelCards: cards,
            dragHandles: handles,
            getConfig: () => ({ runtime: { popupPanelOrder: ['a', 'b'] } }),
            scheduleAutoSave: () => saves++
        });

        handles[0].emit('pointerdown', {
            pointerType: 'touch',
            pointerId: 7,
            target: handles[0],
            currentTarget: handles[0],
            preventDefault() {}
        });
        sandbox.emit('pointerup', { pointerId: 7 });
        assert.equal(saves, 0, 'pointerup without changing order must not call scheduleAutoSave');

        cards[0].emit('dragstart', { dataTransfer: { effectAllowed: '', setData() {} } });
        cards[0].emit('dragend', {});
        assert.equal(saves, 0, 'dragend without changing order must not call scheduleAutoSave');
    });

    await runTest('popup panel reorder: startPointerDrag calls setPointerCapture when supported', () => {
        const sandbox = createSandbox();
        sandbox.GestureExtension.shared.config = { DEFAULT_POPUP_PANEL_ORDER: ['a', 'b'] };
        load(sandbox, 'ui/popup/popup-panel-reorder.js');

        const root = new FakeElement('main');
        const card = new FakeElement('section');
        card.dataset = { panelId: 'a' };
        card.classList.add('card');
        root.appendChild(card);
        root.querySelectorAll = () => [card];

        const capturedIds = [];
        const handle = new FakeElement('button');
        handle.closest = () => card;
        handle.setPointerCapture = (id) => capturedIds.push(id);

        sandbox.GestureExtension.ui.popupPanelReorder.initPanelReorder({
            popupRoot: root,
            panelCards: [card],
            dragHandles: [handle],
            getConfig: () => ({ runtime: { popupPanelOrder: ['a'] } }),
            scheduleAutoSave: () => {}
        });

        handle.emit('pointerdown', {
            pointerType: 'touch',
            pointerId: 7,
            target: handle,
            currentTarget: handle,
            preventDefault() {}
        });
        sandbox.emit('pointerup', { pointerId: 7 });
        assert.ok(capturedIds.includes(7), 'startPointerDrag must call setPointerCapture with pointerId');
    });

    await runTest('popup CSS: .drag-handle sets touch-action: none', () => {
        const css = read('ui/popup/popup.css');
        const mobileCss = readMobilePopupCss();
        const desktopDragRule = css.match(/\.drag-handle\s*\{[^}]*\}/s)?.[0] || '';
        const mobileDragRule = mobileCss?.match(/\.drag-handle\s*\{[^}]*\}/s)?.[0] || '';
        assert.ok(
            /touch-action:\s*none/.test(desktopDragRule) || /touch-action:\s*none/.test(mobileDragRule),
            '.drag-handle must set touch-action: none in popup.css or popup-mobile.css'
        );
    });

    await runTest('popup CSS: button.secondary:hover avoids hardcoded white rgba', () => {
        const css = read('ui/popup/popup.css');
        const hoverRule = css.match(/button\.secondary:hover\s*\{[^}]*\}/s);
        assert.ok(hoverRule, 'button.secondary:hover rule exists');
        assert.doesNotMatch(
            hoverRule[0],
            /background:\s*rgba\(\s*255\s*,\s*255\s*,\s*255\s*,/i,
            'button.secondary:hover must use a theme-aware token instead of hardcoded white rgba'
        );
    });

    await runTest('mobile popup CSS: .card-title-actions gives enough width/gap for drag-handle and toggle', () => {
        const mobileCss = readMobilePopupCss();
        if (!mobileCss) return;

        const actionsRule = mobileCss.match(/\.card-title-actions\s*\{[^}]*\}/s)?.[0];
        assert.ok(actionsRule, '.card-title-actions rule exists in popup-mobile.css');
        const widthMatch = actionsRule.match(/\bwidth:\s*(\d+)px/);
        const flexBasisMatch = actionsRule.match(/\bflex:\s*0\s+0\s+(\d+)px/);
        if (widthMatch) {
            assert.ok(Number(widthMatch[1]) >= 72, `.card-title-actions width (${widthMatch[1]}px) must give >= 8px gap for two 32px controls`);
        }
        if (flexBasisMatch) {
            assert.ok(Number(flexBasisMatch[1]) >= 72, `.card-title-actions flex-basis (${flexBasisMatch[1]}px) must give >= 8px gap`);
        }
    });

    await runTest('mobile popup CSS: .drag-handle is not forced to 44px min-height inside a 32px container', () => {
        const mobileCss = readMobilePopupCss();
        if (!mobileCss) return;

        const actionsRule = mobileCss.match(/\.card-title-actions\s*\{[^}]*\}/s)?.[0] || '';
        const actionsHeight = Number(actionsRule.match(/\bheight:\s*(\d+)px/)?.[1] || 0);
        const excludesDragHandle = /button\[data-tap\]:not\(\.drag-handle\)/.test(mobileCss);
        const dragMinHeightMatch = mobileCss.match(
            /(?:button\.drag-handle(?:\[data-tap\])?|\.card(?:-title-actions)?\s+\.drag-handle)\s*\{[^}]*min-height:\s*(\d+(?:px)?|auto)/s
        );
        const dragMinHeightOk = Boolean(
            dragMinHeightMatch &&
                (dragMinHeightMatch[1] === 'auto' || parseInt(dragMinHeightMatch[1], 10) <= (actionsHeight || 32))
        );
        assert.ok(
            excludesDragHandle || dragMinHeightOk,
            '.drag-handle must not be forced to 44px min-height inside a 32px .card-title-actions container'
        );
    });

    await runTest('mobile popup CSS: pins height, removes nested body scroll, and disables blur/transitions', () => {
        const mobileCss = readMobilePopupCss();
        if (!mobileCss) return;

        const bodyRule = mobileCss.match(/\bbody\s*\{[^}]*\}/s)?.[0] || '';
        assert.match(bodyRule, /max-height:\s*none/, 'mobile body must clear desktop 580px max-height');
        assert.match(bodyRule, /overflow:\s*visible/, 'mobile body must not nest a second scroll box');

        const popupRule = mobileCss.match(/\.popup\s*\{[^}]*\}/s)?.[0] || '';
        assert.match(popupRule, /height:\s*var\(--popup-h,\s*100dvh\)/, 'mobile .popup must use pinned --popup-h height');
        assert.match(popupRule, /max-height:\s*var\(--popup-h,\s*100dvh\)/, 'mobile .popup must cap at --popup-h');
        assert.match(popupRule, /min-height:\s*600px/, 'mobile .popup must floor height at 600px');

        const cardRule = mobileCss.match(/\.card\s*\{[^}]*\}/s)?.[0] || '';
        assert.match(cardRule, /backdrop-filter:\s*none/, 'mobile .card must disable backdrop-filter blur');
        assert.match(mobileCss, /animation:\s*none\s*!important/, 'mobile popup must disable animations');
        assert.match(mobileCss, /transition:\s*none\s*!important/, 'mobile popup must disable transitions');
    });

    await runTest('mobile popup init: sets --popup-h from screen height before first paint', () => {
        const builtPath = path.join(ROOT, 'ui/popup/popup-mobile-init.js');
        const sourcePath = path.resolve(__dirname, '../../../../platforms/mobile/gesture/files/ui/popup/popup-mobile-init.js');
        const initPath = fs.existsSync(builtPath) ? builtPath : fs.existsSync(sourcePath) ? sourcePath : null;
        if (!initPath) return;

        const code = fs.readFileSync(initPath, 'utf8');
        const runWithScreen = (screen) => {
            const vars = {};
            const sandbox = createSandbox();
            sandbox.screen = screen;
            sandbox.document.documentElement.style = {
                setProperty: (key, value) => {
                    vars[key] = value;
                }
            };
            require('vm').runInNewContext(code, sandbox, { filename: 'popup-mobile-init.js' });
            return vars['--popup-h'];
        };
        assert.equal(runWithScreen({ height: 915, availHeight: 880 }), '915px');
        assert.equal(runWithScreen({ height: 0, availHeight: 840 }), '840px');
        assert.equal(runWithScreen({ height: 0, availHeight: 0 }), undefined);
    });
};
