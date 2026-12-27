/**
 * Dịch offline bằng Bergamot WASM.
 *
 * - Engine WASM + models KHÔNG nằm trong repo: tải về lần đầu khi người dùng
 *   bật tính năng, lưu IndexedDB (permission unlimitedStorage).
 * - Nguồn model chính thức của Firefox Translations (GCS công khai), engine từ
 *   release browsermt/bergamot-translator v0.4.5.
 * - Hỗ trợ cặp: en→vi (ưu tiên). Vi→en và cặp khác rơi về online.
 * - Mọi file tải về đều pin sha256. Engine (code thực thi) được kiểm hash mỗi
 *   lần SW khởi động trong isReady(); model/lex/vocab chỉ kiểm tồn tại ở đó và
 *   được kiểm sha256 một lần mỗi cặp mỗi vòng đời SW trong ensureModelLoaded()
 *   (verifyInstalledPins) trước khi nạp; sai thì xoá file của cặp đó để tải lại.
 */
(() => {
    const ext = globalThis.GestureExtension;
    ext.background = ext.background || {};
    const store = ext.shared.offlineStore;

    const STATE_KEY = 'gestureOfflineTranslationState';

    const ENGINE_BASE = 'https://github.com/browsermt/bergamot-translator/releases/download/v0.4.5';
    const MODEL_BASE = 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data';

    const TRANSLATE_ENGINE_FILES = [
        {
            key: 'engine.glue',
            url: `${ENGINE_BASE}/bergamot-translator-worker.js`,
            label: 'Glue JS',
            gz: false,
            isText: true,
            sha256: 'c119d3af0995aae1747c904f8db8e49447144330e4c7bf0ace410a6a0e22edf0'
        },
        {
            key: 'engine.wasm',
            url: `${ENGINE_BASE}/bergamot-translator-worker.wasm`,
            label: 'Engine WASM (~5MB)',
            gz: false,
            sha256: '492c78592c29362ba27c22e5bf1a6a1e70af46341af4089dcffdf99cee1527dc'
        }
    ];

    // File của engine TTS offline cũ (ORT ~9MB) — không còn dùng, dọn khỏi IndexedDB.
    const LEGACY_KEYS = ['tts:ortwasm'];

    const PAIRS = {
        'en-vi': {
            sourceLanguage: 'en',
            targetLanguage: 'vi',
            exportDir: '/models/en-vi/test_prompsit_Ep8JhBQ3QRizDT91JVy8KQ/exported',
            filePrefix: 'envi',
            modelSha256: '04fa6044593a404c2aa02b3096f203880852df6f8f41e5eb966ed9f2b4366737',
            lexSha256: '18116817fcd3d24dcdfd97cb57e9e60472800dae3b8a007f6f36d61d645f699c',
            vocabSha256: '76daa9a49e393e50c865c889290e4dc36e9453e5e1ec9df7b9f3bc39ea782537'
        }
    };

    function buildDownloadPlan() {
        const items = [...TRANSLATE_ENGINE_FILES];
        Object.entries(PAIRS).forEach(([pairKey, pair]) => {
            items.push(
                {
                    key: `${pairKey}:model`,
                    url: `${MODEL_BASE}${pair.exportDir}/model.${pair.filePrefix}.intgemm.alphas.bin.gz`,
                    label: `Model ${pair.sourceLanguage}→${pair.targetLanguage}`,
                    gz: true,
                    sha256: pair.modelSha256
                },
                {
                    key: `${pairKey}:lex`,
                    url: `${MODEL_BASE}${pair.exportDir}/lex.50.50.${pair.filePrefix}.s2t.bin.gz`,
                    label: `Lexicon ${pair.sourceLanguage}→${pair.targetLanguage}`,
                    gz: true,
                    sha256: pair.lexSha256
                },
                {
                    key: `${pairKey}:vocab`,
                    url: `${MODEL_BASE}${pair.exportDir}/vocab.${pair.filePrefix}.spm.gz`,
                    label: `Vocab ${pair.sourceLanguage}→${pair.targetLanguage}`,
                    gz: true,
                    sha256: pair.vocabSha256
                }
            );
        });
        return items;
    }

    const DOWNLOAD_PLAN = buildDownloadPlan();
    const TRANSLATE_REQUIRED_KEYS = [
        ...TRANSLATE_ENGINE_FILES.map((item) => item.key),
        ...Object.keys(PAIRS).flatMap((pairKey) => [`${pairKey}:model`, `${pairKey}:lex`, `${pairKey}:vocab`])
    ];
    const TOTAL_STEPS = DOWNLOAD_PLAN.length;

    const MODEL_CONFIG = store.MODEL_CONFIG;

    let state = { status: 'idle', step: 0, totalSteps: TOTAL_STEPS, label: '', error: '' };
    let stateDirty = false;
    let readyCache = null;
    let downloadChain = null;
    let activeDownloadAbort = null;
    // Token hủy tải: removeModel() tăng token này để vòng tải đang bay dừng lại
    // thay vì ghi đè file vừa xoá rồi nạp sẵn model đã bị xoá.
    let downloadGeneration = 0;
    // Cặp đã qua kiểm sha256 model/lex/vocab trong vòng đời SW này (một lần/cặp).
    const verifiedPairs = new Set();

    // Cache sẵn sàng chỉ sống theo modelGeneration + TTL: tải xong/xoá model/state
    // đổi từ realm khác đều tăng generation và xoá verifiedPairs, còn TTL chặn trường
    // hợp file bị đổi ngoài tầm kiểm soát của SW này trong lúc SW sống lâu. Giới hạn
    // còn lại: thay đổi IDB hoàn toàn ngoài kênh storage chỉ được phát hiện sau TTL.
    let modelGeneration = 0;
    let readyCacheGeneration = -1;
    let readyCacheAt = 0;
    const READY_CACHE_TTL_MS = 30000;
    const PREWARM_GATE_KEY = 'gestureOfflinePrewarmAt';
    const PREWARM_GATE_MS = 10 * 60 * 1000;
    let lastPrewarmAt = 0;
    function invalidateModelCache() {
        modelGeneration += 1;
        readyCache = null;
        readyCacheAt = 0;
        verifiedPairs.clear();
    }

    // Lý do lượt dịch offline gần nhất thất bại (trước đây mọi lỗi đều bị nuốt
    // thành null nên không truy được vì sao lượt đó rơi xuống online). Lỗi ghi
    // theo cặp để lượt dịch của cặp/tab khác không bị gán nhầm lý do.
    let lastFailure = null;
    const failuresByPair = new Map();
    function recordFailure(reason, detail, pairKey) {
        const failure = {
            reason,
            message: detail instanceof Error ? detail.message : String(detail || ''),
            at: Date.now(),
            ...(pairKey ? { pairKey } : {})
        };
        lastFailure = failure;
        if (pairKey) {
            failuresByPair.set(pairKey, failure);
        }
        return failure;
    }
    function clearFailure(pairKey) {
        if (pairKey) {
            failuresByPair.delete(pairKey);
        }
        if (!pairKey || lastFailure?.pairKey === pairKey) {
            lastFailure = pairKey ? ([...failuresByPair.values()].sort((a, b) => b.at - a.at)[0] ?? null) : null;
        }
    }
    function getLastFailure(pairKey) {
        if (pairKey) {
            return failuresByPair.get(pairKey) ?? null;
        }
        return lastFailure;
    }

    // Lệnh load đang bay tới engine theo từng cặp — gộp các lượt gọi trùng lặp
    // để taskChain của offscreen không xếp hàng chờ nạp lại cùng một model.
    const loadInFlight = new Map();

    chrome.storage.local
        .get(STATE_KEY)
        .then((saved) => {
            // Không để hydration trễ từ storage ghi đè trạng thái live mới hơn.
            if (stateDirty) {
                return;
            }
            if (saved && saved[STATE_KEY]) {
                state = { ...state, ...saved[STATE_KEY] };
                if (state.status === 'downloading') {
                    // SW từng chết giữa lúc tải: không lặng lẽ về idle như chưa có gì.
                    // Giữ step/label để thấy dừng ở file nào; tải lại sẽ bỏ qua file
                    // đã khớp pin trong IDB nên coi như resume theo từng file.
                    state = {
                        ...state,
                        status: 'error',
                        error: 'Tải offline bị gián đoạn (service worker đã dừng). Nhấn tải lại để tiếp tục — các file đã tải xong được giữ lại.'
                    };
                    chrome.storage.local.set({ [STATE_KEY]: state }).catch(() => {});
                }
            }
        })
        .catch(() => {});

    // State offline đổi từ realm khác (vd nơi khác xoá/tải lại model): cache sẵn sàng
    // và verifiedPairs của SW này không còn đúng, huỷ để lần kiểm tra sau đọc lại IDB.
    try {
        chrome.storage.onChanged?.addListener((changes, areaName) => {
            if (areaName === 'local' && changes[STATE_KEY]) {
                invalidateModelCache();
            }
        });
    } catch {
        // Không nghe được storage change: TTL trong isReady() vẫn chặn cache quá cũ.
    }

    async function computeInstalled() {
        try {
            return await isReady();
        } catch {
            return false;
        }
    }

    async function broadcastState() {
        const installed = await computeInstalled();
        const status = state.status === 'idle' && installed ? 'ready' : state.status;
        chrome.runtime.sendMessage({ type: 'gesture-ext/offline-state', payload: { ...state, status, installed } }).catch(() => {});
    }

    const persistState = async () => {
        await chrome.storage.local.set({ [STATE_KEY]: state });
        // Chờ thông báo xong: SW có thể ngủ ngay sau khi setState trả về, và
        // broadcast chưa gửi thì popup giữ trạng thái cũ gây hiểu lầm.
        await broadcastState().catch(() => {});
    };

    const setState = async (patch) => {
        stateDirty = true;
        state = { ...state, ...patch };
        await persistState();
    };

    const { idbGet, idbPut, idbDelete, sha256Hex, gunzipIfNeeded, fetchBuffer, prepareAligned, ensureOffscreen, sendToEngine } = store;

    LEGACY_KEYS.forEach((key) => idbDelete(key).catch(() => {}));

    // File đã lưu có khớp hash pin không (glue lưu dạng text → encode lại UTF-8).
    async function storedMatchesPin(item, stored) {
        if (!stored) {
            return false;
        }
        if (!item.sha256) {
            return true;
        }
        const bytes = typeof stored === 'string' ? new TextEncoder().encode(stored) : stored;
        return (await sha256Hex(bytes)) === item.sha256;
    }

    // Kiểm sha256 của model/lex/vocab đã cài theo pin — isReady() chỉ kiểm
    // tồn tại (rẻ) cho các file này. Chạy một lần mỗi cặp mỗi vòng đời SW;
    // sai pin thì ghi 'model-corrupt', xoá file của cặp và ném lỗi để caller
    // rơi vào đường 'load-failed' sẵn có.
    async function verifyInstalledPins(pairKey) {
        if (verifiedPairs.has(pairKey)) {
            return true;
        }
        const pair = PAIRS[pairKey];
        if (!pair) {
            throw new Error(`Cặp offline không hỗ trợ: ${pairKey}`);
        }
        const keys = [`${pairKey}:model`, `${pairKey}:lex`, `${pairKey}:vocab`];
        const items = DOWNLOAD_PLAN.filter((item) => keys.includes(item.key));
        for (const item of items) {
            if (!(await storedMatchesPin(item, await idbGet(item.key)))) {
                recordFailure('model-corrupt', item.key, pairKey);
                await Promise.all(keys.map((key) => idbDelete(key).catch(() => {})));
                invalidateModelCache();
                throw new Error(`Model offline hỏng (sai sha256): ${item.key}`);
            }
        }
        verifiedPairs.add(pairKey);
        return true;
    }

    // ---- Host dự phòng cho MOBILE (Kiwi/Chromium Android) -------------------
    /* global importScripts */
    let swLoadPromises = new Map();
    let swRuntimePromise = null;
    let swService = null;
    const swModels = new Map();

    const deleteWasmObject = (obj) => {
        try {
            obj?.delete?.();
        } catch {
            // Bỏ qua lỗi giải phóng WASM khi dọn dẹp để không che lỗi gốc.
        }
    };

    const deleteSwModels = () => {
        for (const model of swModels.values()) {
            deleteWasmObject(model);
        }
        swModels.clear();
        swLoadPromises.clear();
    };

    const resetSwRuntime = () => {
        deleteSwModels();
        deleteWasmObject(swService);
        swService = null;
        swRuntimePromise = null;
    };

    function ensureSwRuntime() {
        if (swService) {
            return Promise.resolve();
        }
        if (swRuntimePromise) {
            return swRuntimePromise;
        }
        swRuntimePromise = (async () => {
            if (typeof globalThis.WorkerGlobalScope !== 'function' || typeof importScripts !== 'function') {
                throw new Error('Môi trường hiện tại không hỗ trợ chạy WASM trực tiếp (thiếu WorkerGlobalScope)');
            }
            const [glueBuf, wasmBytes] = await Promise.all([idbGet('engine.glue'), idbGet('engine.wasm')]);
            if (!glueBuf || !wasmBytes) {
                throw new Error('Thiếu engine offline trong IndexedDB');
            }
            const glueText = typeof glueBuf === 'string' ? glueBuf : new TextDecoder().decode(glueBuf);
            const glueUrl = URL.createObjectURL(new Blob([glueText], { type: 'text/javascript' }));
            try {
                self.Module = { wasmBinary: wasmBytes, print() {}, printErr() {} };
                await new Promise((resolve, reject) => {
                    const timeout = setTimeout(() => reject(new Error('SW WASM init timeout')), 30000);
                    self.Module.onRuntimeInitialized = () => {
                        clearTimeout(timeout);
                        resolve();
                    };
                    try {
                        importScripts(glueUrl);
                    } catch (error) {
                        clearTimeout(timeout);
                        reject(error);
                    }
                });
                swService = new self.Module.BlockingService({ cacheSize: 64 });
            } finally {
                URL.revokeObjectURL(glueUrl);
            }
        })().catch((error) => {
            swRuntimePromise = null;
            throw error;
        });
        return swRuntimePromise;
    }

    async function ensureSwModel(pairKey) {
        if (swModels.has(pairKey)) {
            return swModels.get(pairKey);
        }
        const existing = swLoadPromises.get(pairKey);
        if (existing) {
            return existing;
        }
        const loadPromise = (async () => {
            await ensureSwRuntime();
            const [modelBytes, lexBuf, vocabBuf] = await Promise.all([
                idbGet(`${pairKey}:model`),
                idbGet(`${pairKey}:lex`),
                idbGet(`${pairKey}:vocab`)
            ]);
            if (!modelBytes || !lexBuf || !vocabBuf) {
                throw new Error(`Thiếu model ${pairKey}`);
            }
            let alignedModel = null;
            let alignedShortlist = null;
            let alignedVocab = null;
            let alignedVocabs = null;
            try {
                alignedModel = prepareAligned(modelBytes, self.Module, 256);
                alignedShortlist = prepareAligned(lexBuf, self.Module, 64);
                alignedVocab = prepareAligned(vocabBuf, self.Module, 64);
                alignedVocabs = new self.Module.AlignedMemoryList();
                alignedVocabs.push_back(alignedVocab);
                const model = new self.Module.TranslationModel(MODEL_CONFIG, alignedModel, alignedShortlist, alignedVocabs, null);
                swModels.set(pairKey, model);
                return model;
            } catch (error) {
                deleteWasmObject(alignedVocabs);
                deleteWasmObject(alignedVocab);
                deleteWasmObject(alignedShortlist);
                deleteWasmObject(alignedModel);
                throw error;
            }
        })().catch((error) => {
            swLoadPromises.delete(pairKey);
            throw error;
        });
        swLoadPromises.set(pairKey, loadPromise);
        return loadPromise;
    }

    function translateInSw(pairKey, text) {
        const model = swModels.get(pairKey);
        const input = new self.Module.VectorString();
        const options = new self.Module.VectorResponseOptions();
        input.push_back(String(text || ''));
        let results = null;
        try {
            results = swService.translate(model, input, options);
            const out = results.size() > 0 ? String(results.get(0).getTranslatedText() || '') : '';
            return out.trim();
        } finally {
            try {
                results?.delete();
            } catch {
                // Giải phóng lần hai có thể ném; không nuốt kết quả/lỗi gốc.
            }
            input.delete();
            options.delete();
        }
    }

    // ---- API công khai --------------------------------------------------------
    function normalizeLang(lang) {
        return String(lang || '')
            .trim()
            .split(/[-_]/)[0]
            .toLowerCase();
    }

    // Chỉ en→vi có model offline. Nguồn chưa rõ ('auto') hoặc cặp khác → online.
    function resolvePair(sourceLanguage, targetLanguage) {
        const src = normalizeLang(sourceLanguage);
        const trg = normalizeLang(targetLanguage);
        if (src === 'en' && trg === 'vi' && PAIRS['en-vi']) {
            return 'en-vi';
        }
        return null;
    }

    async function isEnabled() {
        try {
            const config = await ext.shared.storage.getConfig();
            return !!(config && config.offlineTranslation && config.offlineTranslation.enabled);
        } catch {
            return false;
        }
    }

    async function isReady() {
        if (
            readyCache !== null &&
            readyCacheGeneration === modelGeneration &&
            Date.now() - readyCacheAt < READY_CACHE_TTL_MS
        ) {
            return readyCache;
        }
        const generation = modelGeneration;
        const files = await Promise.all(TRANSLATE_REQUIRED_KEYS.map((key) => idbGet(key)));
        let ready = files.every((file) => !!file);
        if (ready) {
            // Engine là code thực thi: kiểm hash mỗi lần SW khởi động (kể cả bản
            // tải trước khi có pin); sai thì xoá để lần tải sau lấy lại.
            for (const item of TRANSLATE_ENGINE_FILES) {
                if (!(await storedMatchesPin(item, files[TRANSLATE_REQUIRED_KEYS.indexOf(item.key)]))) {
                    await idbDelete(item.key).catch(() => {});
                    ready = false;
                }
            }
        }
        readyCache = ready;
        readyCacheGeneration = generation;
        readyCacheAt = Date.now();
        return readyCache;
    }

    function isPairSupported(sourceLanguage, targetLanguage) {
        return resolvePair(sourceLanguage, targetLanguage) !== null;
    }

    async function getStatus() {
        const installed = await computeInstalled();
        const host = typeof chrome.offscreen?.createDocument === 'function' ? 'offscreen' : 'service-worker';
        return { ...state, status: state.status === 'idle' && installed ? 'ready' : state.status, installed, host, lastFailure };
    }

    // Nạp engine + model vào bộ nhớ trước (không dịch): lần dịch thật đầu
    // tiên vì vậy không phải trả chi phí nạp lạnh. Chỉ chạy khi đã bật +
    // model sẵn sàng; thất bại thì ghi lastFailure chứ không ném ra ngoài.
    async function ensureModelLoaded(pairKey) {
        await verifyInstalledPins(pairKey);
        if (typeof chrome.offscreen?.createDocument === 'function') {
            await ensureOffscreen();
            let pending = loadInFlight.get(pairKey);
            if (!pending) {
                pending = (async () => {
                    const load = await sendToEngine('offline-engine/load', { pair: pairKey }, 30000);
                    if (!load?.ok) {
                        throw new Error(load?.error || 'Offline engine load failed');
                    }
                })();
                loadInFlight.set(pairKey, pending);
                pending
                    .catch(() => {})
                    .finally(() => {
                        if (loadInFlight.get(pairKey) === pending) {
                            loadInFlight.delete(pairKey);
                        }
                    });
            }
            await pending;
            return true;
        }
        await ensureSwModel(pairKey);
        return true;
    }

    // Prewarm khi SW thức dậy chỉ chạy tối đa một lần mỗi PREWARM_GATE_MS (mốc lưu
    // ở storage nên qua được các lần SW ngủ/thức): trước đây mọi lần wake đều nạp
    // lại ~40MB WASM vào offscreen. force=true (vừa tải xong) bỏ qua cổng này.
    async function prewarm(force = false) {
        let currentPairKey = null;
        try {
            if (!(await isEnabled()) || !(await isReady())) {
                return false;
            }
            if (!force) {
                const now = Date.now();
                if (lastPrewarmAt && now - lastPrewarmAt < PREWARM_GATE_MS) {
                    return false;
                }
                try {
                    const saved = await chrome.storage.local.get(PREWARM_GATE_KEY);
                    const stampedAt = Number(saved?.[PREWARM_GATE_KEY]);
                    if (Number.isFinite(stampedAt) && stampedAt > 0 && now - stampedAt < PREWARM_GATE_MS) {
                        lastPrewarmAt = stampedAt;
                        return false;
                    }
                } catch {
                    // Đọc mốc lỗi: cứ prewarm như thường, cùng lắm tốn thêm một lần nạp.
                }
            }
            lastPrewarmAt = Date.now();
            try {
                await chrome.storage.local.set({ [PREWARM_GATE_KEY]: lastPrewarmAt });
            } catch {
                // Ghi mốc lỗi: cổng trong bộ nhớ vẫn chặn các wake còn lại của SW này.
            }
            for (const pairKey of Object.keys(PAIRS)) {
                currentPairKey = pairKey;
                await ensureModelLoaded(pairKey);
            }
            return true;
        } catch (error) {
            recordFailure('load-failed', error, currentPairKey);
            return false;
        }
    }

    async function startDownload() {
        if (downloadChain) {
            return { ok: false, error: 'Đang tải' };
        }
        downloadChain = (async () => {
            const generation = downloadGeneration;
            const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
            activeDownloadAbort = abortController;
            const cancelled = () => ({ ok: false, error: 'Đã huỷ tải offline' });
            try {
                await setState({ status: 'downloading', step: 0, totalSteps: TOTAL_STEPS, label: '', error: '' });
                for (let index = 0; index < DOWNLOAD_PLAN.length; index += 1) {
                    const item = DOWNLOAD_PLAN[index];
                    if (await storedMatchesPin(item, await idbGet(item.key))) {
                        continue;
                    }
                    await setState({ step: index, label: `Đang tải ${item.label}…` });
                    const compressed = await fetchBuffer(item.url, abortController ? { signal: abortController.signal } : undefined);
                    const raw = await gunzipIfNeeded(compressed, item.gz);
                    if (item.sha256 && (await sha256Hex(raw)) !== item.sha256) {
                        throw new Error(`Checksum sai cho ${item.label}`);
                    }
                    if (generation !== downloadGeneration) {
                        return cancelled();
                    }
                    await idbPut(item.key, item.isText ? new TextDecoder().decode(raw) : raw);
                    // removeModel() đã tăng token trong lúc tải: dừng lặng lẽ,
                    // không đặt ready/prewarm cho model đang bị xoá.
                    if (generation !== downloadGeneration) {
                        return cancelled();
                    }
                }
                if (generation !== downloadGeneration) {
                    return cancelled();
                }
                invalidateModelCache();
                deleteSwModels();
                await setState({ status: 'ready', step: TOTAL_STEPS, label: 'Đã sẵn sàng', error: '' });
                // Nạp sẵn vào bộ nhớ để lượt dịch đầu tiên không trả chi phí nạp lạnh.
                // force: model vừa thay đổi, không để cổng prewarm lúc SW thức bỏ qua.
                void prewarm(true);
                return { ok: true };
            } catch (error) {
                if (generation !== downloadGeneration) {
                    return cancelled();
                }
                await setState({ status: 'error', error: String(error?.message || error) });
                return { ok: false, error: String(error?.message || error) };
            } finally {
                if (activeDownloadAbort === abortController) {
                    activeDownloadAbort = null;
                }
                downloadChain = null;
            }
        })();
        return downloadChain;
    }

    async function removeModel() {
        // Huỷ lượt tải đang bay trước: tăng token để vòng tải dừng sau file
        // vừa ghi, rồi chờ nó kết thúc mới xoá — tránh file bị ghi lại sau xoá.
        downloadGeneration += 1;
        try {
            activeDownloadAbort?.abort();
        } catch {
            // AbortController của môi trường khác.
        }
        if (downloadChain) {
            try {
                await downloadChain;
            } catch {
                // Lượt tải đã tự ghi trạng thái lỗi; xoá vẫn phải tiếp tục.
            }
        }
        await Promise.all([...TRANSLATE_REQUIRED_KEYS, ...LEGACY_KEYS].map((key) => idbDelete(key)));
        invalidateModelCache();
        readyCache = false;
        readyCacheGeneration = modelGeneration;
        readyCacheAt = Date.now();
        loadInFlight.clear();
        resetSwRuntime();
        // Giải phóng WASM Bergamot đang nằm trong offscreen.
        await globalThis.BrowsezOffscreen?.closeOffscreenDocument?.();
        await setState({ status: 'idle', step: 0, label: '', error: '' });
        return { ok: true };
    }

    async function tryTranslate({ text, sourceLanguage, targetLanguage, budgetMs }) {
        const pairKey = resolvePair(sourceLanguage, targetLanguage);
        const srcKey = normalizeLang(sourceLanguage);
        const trgKey = normalizeLang(targetLanguage);
        const failurePairKey = pairKey || (srcKey && trgKey ? `${srcKey}-${trgKey}` : null);
        try {
            if (!text || !pairKey) {
                recordFailure('pair-unsupported', `${sourceLanguage || '?'}→${targetLanguage || '?'}`, failurePairKey);
                return null;
            }
            if (!(await isReady())) {
                recordFailure('not-ready', '', pairKey);
                return null;
            }

            // Pha 1 — nạp model, NGOÀI ngân sách dịch. Nạp lạnh lần đầu (tạo
            // offscreen + instantiate WASM + dựng TranslationModel ~40MB) có
            // thể tốn vài giây; lệnh load đã có trần riêng 30s trong
            // sendToEngine. Cắt ngang pha này theo budgetMs từng là nguyên
            // nhân mọi lượt dịch đầu tiên đều rơi xuống online.
            try {
                await ensureModelLoaded(pairKey);
            } catch (error) {
                recordFailure('load-failed', error, pairKey);
                // Model có thể hỏng sau khi đã verify trong đời SW này: bỏ cache để
                // lần sau kiểm lại từ IDB (kể cả sha256) thay vì tin bản đã verify.
                readyCache = null;
                verifiedPairs.delete(pairKey);
                return null;
            }

            // Pha 2 — dịch: chịu ngân sách budgetMs như cũ.
            const budget = Math.min(15000, Math.max(300, Number.isFinite(budgetMs) ? budgetMs : 1200));
            let failure = null;
            let result = null;
            if (typeof chrome.offscreen?.createDocument === 'function') {
                let expired = false;
                let timer = null;
                const translatePromise = sendToEngine('offline-engine/translate', { text, pair: pairKey }, budget)
                    .then((response) => String(response?.text || '').trim() || null)
                    .catch((error) => {
                        failure = { reason: 'engine-error', message: error?.message || String(error) };
                        return null;
                    });
                const winner = await Promise.race([
                    translatePromise,
                    new Promise((resolve) => {
                        timer = setTimeout(() => {
                            expired = true;
                            resolve(undefined);
                        }, budget);
                    })
                ]).finally(() => {
                    if (timer) clearTimeout(timer);
                });
                result = winner ?? null;
                if (!result && expired) {
                    failure = { reason: 'translate-timeout', message: `Engine không trả lời trong ${budget}ms` };
                }
            } else {
                result = translateInSw(pairKey, text) || null;
            }

            if (!result) {
                recordFailure(failure?.reason || 'empty-result', failure?.message, pairKey);
                return null;
            }
            clearFailure(pairKey);
            return result;
        } catch (error) {
            recordFailure('engine-error', error, failurePairKey);
            return null;
        }
    }

    ext.background.offlineTranslation = {
        isEnabled,
        isPairSupported,
        getStatus,
        getLastFailure,
        prewarm,
        startDownload,
        removeModel,
        tryTranslate
    };
})();
