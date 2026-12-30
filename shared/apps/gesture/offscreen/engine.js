/**
 * Offscreen document: chạy các model dịch offline Bergamot (WASM).
 *
 * Luồng:
 *   1. Background tải engine (.wasm/.js) + models (.bin.gz đã giải nén) vào IndexedDB
 *   2. Trang này đọc file từ IndexedDB, khởi tạo Module emscripten với
 *      `wasmBinary` (không cần eval — CSP chỉ cần 'wasm-unsafe-eval')
 *   3. Nhận message `offline-engine/translate` {text, pair} từ service worker
 *
 * Cách dùng API sao chép 1:1 từ demo chính thức mozilla/translate/js/worker.js
 * (BlockingService + TranslationModel(config, model, shortlist, vocabs, null)).
 */
/* global Module */
(() => {
    const store = globalThis.GestureExtension?.shared?.offlineStore;
    if (!store) throw new Error('offlineStore not loaded');

    let translationService = null;
    const translationModels = new Map(); // pairKey -> TranslationModel
    const loadPromises = new Map();
    let runtimeReady = null;
    // Tuần tự hoá mọi tác vụ nặng để các request dồn tới không đè nhau
    let taskChain = Promise.resolve();

    const MODEL_CONFIG = store.MODEL_CONFIG;
    const { idbGet } = store;

    // Offscreen giữ WASM Bergamot trong bộ nhớ suốt phiên. Rảnh
    // IDLE_CLOSE_MS thì báo service worker đóng document (SW có thể đã ngủ nên
    // bộ đếm nằm ở đây; message sẽ đánh thức SW). Trên Android rút xuống
    // 90 giây để giải phóng heap WASM sớm, đỡ tốn RAM nền.
    const IDLE_CLOSE_MS = (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '')) ? 90 * 1000 : 5 * 60 * 1000;
    let activeTasks = 0;
    let idleTimer = null;
    const scheduleIdleClose = (delay = IDLE_CLOSE_MS) => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
            idleTimer = null;
            if (activeTasks === 0) {
                chrome.runtime.sendMessage({ type: 'gesture-ext/offscreen-idle' }).catch(() => {});
            } else {
                // Tác vụ mới bắt đầu đúng lúc hẹn đóng: đừng đóng document
                // giữa chừng, hẹn kiểm tra lại sau 5 giây.
                scheduleIdleClose(5000);
            }
        }, delay);
    };
    globalThis.GestureOffscreenIdle = {
        begin() {
            activeTasks += 1;
            clearTimeout(idleTimer);
            idleTimer = null;
        },
        end() {
            activeTasks = Math.max(0, activeTasks - 1);
            if (activeTasks === 0) scheduleIdleClose();
        }
    };
    scheduleIdleClose();

    // Chỉ nhận lệnh từ service worker của chính extension (không từ content script).
    const isTrustedSender = (sender) => !sender?.tab && (!sender?.id || sender.id === chrome.runtime.id);

    function prepareAlignedMemory(buffer, alignment) {
        return store.prepareAligned(buffer, Module, alignment);
    }

    const MAX_TRANSLATE_TEXT_LENGTH = 50000;

    function initRuntime() {
        if (runtimeReady) {
            return runtimeReady;
        }
        runtimeReady = (async () => {
            const wasmBytes = await idbGet('engine.wasm');
            if (!wasmBytes) {
                throw new Error('Thiếu engine.wasm trong IndexedDB');
            }
            self.Module = {
                wasmBinary: wasmBytes,
                print() {},
                printErr() {}
            };
            // Nạp glue emscripten sau khi Module đã được định nghĩa; glue sẽ
            // instantiate wasmBinary và gọi onRuntimeInitialized khi sẵn sàng.
            await new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'bergamot-translator-worker.js';
                const timeout = setTimeout(() => {
                    script.remove?.();
                    reject(new Error('WASM init timeout'));
                }, 30000);
                self.Module.onRuntimeInitialized = () => {
                    clearTimeout(timeout);
                    resolve();
                };
                script.onerror = () => {
                    clearTimeout(timeout);
                    script.remove?.();
                    reject(new Error('Nạp bergamot glue thất bại'));
                };
                document.head.appendChild(script);
            });
            return new Module.BlockingService({ cacheSize: 64 });
        })().catch((error) => {
            runtimeReady = null;
            throw error;
        });
        return runtimeReady;
    }

    const deleteWasmObject = (obj) => {
        try {
            obj?.delete?.();
        } catch {
            // Bỏ qua lỗi giải phóng WASM khi dọn dẹp để giữ nguyên lỗi gốc.
        }
    };

    async function loadModel(pairKey) {
        if (translationModels.has(pairKey)) {
            return translationModels.get(pairKey);
        }
        const existing = loadPromises.get(pairKey);
        if (existing) {
            return existing;
        }
        const loadPromise = (async () => {
            translationService = await initRuntime();
            const [modelBytes, lexBuf, vocabBuf] = await Promise.all([
                idbGet(`${pairKey}:model`),
                idbGet(`${pairKey}:lex`),
                idbGet(`${pairKey}:vocab`)
            ]);
            if (!modelBytes || !lexBuf || !vocabBuf) {
                throw new Error(`Thiếu model ${pairKey} trong IndexedDB`);
            }
            let alignedModel = null;
            let alignedShortlist = null;
            let alignedVocab = null;
            let alignedVocabs = null;
            try {
                alignedModel = prepareAlignedMemory(modelBytes, 256);
                alignedShortlist = prepareAlignedMemory(lexBuf, 64);
                alignedVocab = prepareAlignedMemory(vocabBuf, 64);
                alignedVocabs = new Module.AlignedMemoryList();
                alignedVocabs.push_back(alignedVocab);
                const model = new Module.TranslationModel(MODEL_CONFIG, alignedModel, alignedShortlist, alignedVocabs, null);
                translationModels.set(pairKey, model);
                return model;
            } catch (error) {
                deleteWasmObject(alignedVocabs);
                deleteWasmObject(alignedVocab);
                deleteWasmObject(alignedShortlist);
                deleteWasmObject(alignedModel);
                throw error;
            }
        })().catch((error) => {
            loadPromises.delete(pairKey);
            throw error;
        });
        loadPromises.set(pairKey, loadPromise);
        return loadPromise;
    }

    function translateOnce(pairKey, text) {
        const model = translationModels.get(pairKey);
        const input = new Module.VectorString();
        const options = new Module.VectorResponseOptions();
        input.push_back(String(text || ''));
        let results = null;
        try {
            results = translationService.translate(model, input, options);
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

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (!message || String(message.type || '').indexOf('offline-engine/') !== 0) {
            return undefined;
        }
        if (!isTrustedSender(sender)) {
            return undefined;
        }
        const action = String(message.type).slice('offline-engine/'.length);
        globalThis.GestureOffscreenIdle.begin();
        taskChain = taskChain.then(async () => {
            try {
                // sendToEngine bọc {type, payload:{pair,text}}; lệnh cũ/test gửi
                // phẳng {pair, text} ở cấp trên — chấp nhận cả hai dạng.
                const pairKey = String(message.payload?.pair ?? message.pair ?? 'en-vi');
                if (action === 'load') {
                    await loadModel(pairKey);
                    sendResponse({ ok: true });
                    return;
                }
                if (action === 'translate') {
                    const rawText = message.payload?.text ?? message.text;
                    if (typeof rawText !== 'string') {
                        sendResponse({ ok: false, error: 'Nội dung dịch không hợp lệ' });
                        return;
                    }
                    if (rawText.length > MAX_TRANSLATE_TEXT_LENGTH) {
                        sendResponse({ ok: false, error: 'Nội dung dịch quá dài' });
                        return;
                    }
                    await loadModel(pairKey);
                    const text = translateOnce(pairKey, rawText);
                    sendResponse({ ok: true, text });
                    return;
                }
                sendResponse({ ok: false, error: 'Hành động không hỗ trợ' });
            } catch (error) {
                // Port có thể đã chết (SW bỏ cuộc sau timeout): sendResponse ném ở đây
                // sẽ reject taskChain và kẹt mọi task sau — nuốt lỗi gửi.
                try {
                    sendResponse({ ok: false, error: String(error?.message || error) });
                } catch {
                    void 0;
                }
            } finally {
                globalThis.GestureOffscreenIdle.end();
            }
        }).catch(() => {
            // Phòng thủ cuối: một task lỗi không bao giờ được đầu độc chuỗi cho các task sau.
        });
        return true; // phản hồi bất đồng bộ
    });
})();
