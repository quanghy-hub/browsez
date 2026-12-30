// TDD RED tests for Track C offline translation, translate-core, ocr-core, lang-detect,
// selection-query and selection-modifier. Each test runs real source modules inside a fresh
// VM sandbox against boundary-only mocks (IndexedDB, fetch, chrome.*, crypto.subtle, DOM).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');

const GLUE_SHA256 = 'c119d3af0995aae1747c904f8db8e49447144330e4c7bf0ace410a6a0e22edf0';
const WASM_SHA256 = '492c78592c29362ba27c22e5bf1a6a1e70af46341af4089dcffdf99cee1527dc';
const MODEL_SHA256 = '04fa6044593a404c2aa02b3096f203880852df6f8f41e5eb966ed9f2b4366737';
const LEX_SHA256 = '18116817fcd3d24dcdfd97cb57e9e60472800dae3b8a007f6f36d61d645f699c';
const VOCAB_SHA256 = '76daa9a49e393e50c865c889290e4dc36e9453e5e1ec9df7b9f3bc39ea782537';

const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

const withDeadline = (promise, ms, label) =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${label}`)), ms);
        Promise.resolve(promise).then(
            (val) => {
                clearTimeout(timer);
                resolve(val);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });

const createFakeTimers = () => {
    let now = 0;
    let nextId = 1;
    let pending = [];
    return {
        setTimeout(fn, ms = 0) {
            const id = nextId++;
            pending.push({ id, fn, ms: Number(ms), at: now + Math.max(0, Number(ms) || 0) });
            return id;
        },
        clearTimeout(id) {
            pending = pending.filter((entry) => entry.id !== id);
        },
        async advance(ms) {
            const target = now + ms;
            while (true) {
                const due = pending
                    .filter((entry) => entry.at <= target)
                    .sort((a, b) => a.at - b.at || a.id - b.id)[0];
                if (!due) break;
                pending = pending.filter((entry) => entry !== due);
                now = due.at;
                due.fn();
                await flushMicrotasks();
            }
            now = target;
            await flushMicrotasks();
        }
    };
};

const loadScripts = (relativePaths, { globals = {}, shared = {} } = {}) => {
    const ext = { background: {}, shared };
    const sandbox = {
        GestureExtension: ext,
        console: {
            log: () => {},
            warn: () => {},
            error: () => {}
        },
        URL,
        TextEncoder,
        TextDecoder,
        AbortController,
        Response: globalThis.Response,
        DecompressionStream: globalThis.DecompressionStream,
        ReadableStream: globalThis.ReadableStream,
        Blob: globalThis.Blob,
        setTimeout: (fn, ms) => {
            const id = setTimeout(fn, ms);
            id.unref?.();
            return id;
        },
        clearTimeout,
        ...globals
    };
    sandbox.globalThis = sandbox;
    if (!('self' in globals)) sandbox.self = sandbox;
    vm.createContext(sandbox);
    relativePaths.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
    return { ext, sandbox };
};

const readyIdbGet = async (key) => {
    if (key === 'engine.glue') return 'glue';
    if (key === 'engine.wasm') return new Uint8Array([7]);
    if (key.endsWith(':model')) return new Uint8Array([1]);
    if (key.endsWith(':lex')) return new Uint8Array([2]);
    if (key.endsWith(':vocab')) return new Uint8Array([3]);
    return new Uint8Array([1]);
};

const readySha256Hex = async (bytes) => {
    if (typeof bytes === 'string') return GLUE_SHA256;
    const first = bytes && bytes[0];
    if (first === 1) return MODEL_SHA256;
    if (first === 2) return LEX_SHA256;
    if (first === 3) return VOCAB_SHA256;
    if (first === 7) return WASM_SHA256;
    return GLUE_SHA256;
};

const createFakeIndexedDb = ({ abortOnTx = false } = {}) => {
    const data = new Map();
    let openCount = 0;
    let closeCount = 0;

    const makeDb = () => ({
        objectStoreNames: { contains: () => true },
        createObjectStore: () => {},
        close() {
            closeCount += 1;
        },
        transaction() {
            const tx = {
                error: new Error('Transaction aborted'),
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore() {
                    return {
                        get(key) {
                            const req = { result: data.get(key), error: null, onsuccess: null, onerror: null };
                            queueMicrotask(() => {
                                if (abortOnTx) {
                                    tx.onabort?.();
                                } else {
                                    req.onsuccess?.();
                                    tx.oncomplete?.();
                                }
                            });
                            return req;
                        },
                        put(val, key) {
                            queueMicrotask(() => {
                                if (abortOnTx) {
                                    tx.onabort?.();
                                } else {
                                    data.set(key, val);
                                    tx.oncomplete?.();
                                }
                            });
                        },
                        delete(key) {
                            queueMicrotask(() => {
                                if (abortOnTx) {
                                    tx.onabort?.();
                                } else {
                                    data.delete(key);
                                    tx.oncomplete?.();
                                }
                            });
                        }
                    };
                }
            };
            return tx;
        }
    });

    return {
        data,
        getStats: () => ({ openCount, closeCount }),
        indexedDB: {
            open() {
                openCount += 1;
                const req = { result: makeDb(), error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
                queueMicrotask(() => req.onsuccess?.());
                return req;
            }
        }
    };
};

const createFakeModuleTracker = ({ throwOnTranslationModel = false } = {}) => {
    const deleted = {
        service: 0,
        models: 0,
        alignedMemories: 0,
        alignedLists: 0,
        inputs: 0,
        options: 0
    };
    const Module = {
        BlockingService: class {
            delete() {
                deleted.service += 1;
            }
            translate() {
                return {
                    size: () => 1,
                    get: () => ({ getTranslatedText: () => 'Xin chào' }),
                    delete() {}
                };
            }
        },
        AlignedMemory: class {
            constructor(size) {
                this.view = new Int8Array(size);
            }
            getByteArrayView() {
                return this.view;
            }
            delete() {
                deleted.alignedMemories += 1;
            }
        },
        AlignedMemoryList: class {
            constructor() {
                this.items = [];
            }
            push_back(item) {
                this.items.push(item);
            }
            delete() {
                deleted.alignedLists += 1;
            }
        },
        TranslationModel: class {
            constructor() {
                if (throwOnTranslationModel) {
                    throw new Error('Model init failed');
                }
            }
            delete() {
                deleted.models += 1;
            }
        },
        VectorString: class {
            push_back() {}
            delete() {
                deleted.inputs += 1;
            }
        },
        VectorResponseOptions: class {
            delete() {
                deleted.options += 1;
            }
        }
    };
    return { Module, deleted };
};

module.exports = async ({ runTest, assert }) => {
    // ============================================================================
    // 1. shared/offline-store.js
    // ============================================================================
    await runTest('offlineStore: idbGet/idbPut/idbDelete reject when tx.onabort fires instead of hanging', async () => {
        const fakeDb = createFakeIndexedDb({ abortOnTx: true });
        const { ext } = loadScripts(['shared/offline-store.js'], { globals: { indexedDB: fakeDb.indexedDB } });
        const store = ext.shared.offlineStore;

        const isAbortRejection = (err) => err instanceof Error && !/^Timed out after/.test(err.message);
        await assert.rejects(() => withDeadline(store.idbGet('k'), 100, 'idbGet'), isAbortRejection);
        await assert.rejects(() => withDeadline(store.idbPut('k', new Uint8Array([1])), 100, 'idbPut'), isAbortRejection);
        await assert.rejects(() => withDeadline(store.idbDelete('k'), 100, 'idbDelete'), isAbortRejection);
    });

    await runTest('offlineStore: IDB calls reuse a single connection or close every opened connection', async () => {
        const fakeDb = createFakeIndexedDb({ abortOnTx: false });
        const { ext } = loadScripts(['shared/offline-store.js'], { globals: { indexedDB: fakeDb.indexedDB } });
        const store = ext.shared.offlineStore;

        await store.idbPut('a', new Uint8Array([1]));
        await store.idbGet('a');
        await store.idbDelete('a');

        const { openCount, closeCount } = fakeDb.getStats();
        assert.ok(
            openCount === 1 || closeCount === openCount,
            `Expected reused connection or all closed, got openCount=${openCount}, closeCount=${closeCount}`
        );
    });

    await runTest('offlineStore: ensureOffscreen requests reasons ["WORKERS"] without AUDIO_PLAYBACK', async () => {
        const browsezCalls = [];
        const { ext: extWithHelper } = loadScripts(['shared/offline-store.js'], {
            globals: {
                BrowsezOffscreen: {
                    ensureOffscreenDocument: async (opts) => {
                        browsezCalls.push(opts);
                    }
                },
                chrome: { runtime: { getURL: (p) => `chrome-extension://id/${p}` } }
            }
        });
        await extWithHelper.shared.offlineStore.ensureOffscreen();
        assert.deepEqual(Array.from(browsezCalls[0].reasons || []), ['WORKERS']);

        const createCalls = [];
        const { ext: extFallback } = loadScripts(['shared/offline-store.js'], {
            globals: {
                chrome: {
                    runtime: {
                        getURL: (p) => `chrome-extension://id/${p}`,
                        getContexts: async () => []
                    },
                    offscreen: {
                        createDocument: async (opts) => {
                            createCalls.push(opts);
                        }
                    }
                }
            }
        });
        await extFallback.shared.offlineStore.ensureOffscreen();
        assert.deepEqual(Array.from(createCalls[0].reasons || []), ['WORKERS']);
    });

    await runTest('offlineStore: ensureOffscreen fallback filters getContexts by documentUrls for engine.html', async () => {
        const filters = [];
        let created = 0;
        const targetUrl = 'chrome-extension://id/offscreen/engine.html';
        const { ext } = loadScripts(['shared/offline-store.js'], {
            globals: {
                chrome: {
                    runtime: {
                        getURL: (p) => `chrome-extension://id/${p}`,
                        getContexts: async (filter) => {
                            filters.push(filter);
                            // Simulate an unrelated offscreen document already open.
                            if (Array.isArray(filter?.documentUrls) && filter.documentUrls.includes(targetUrl)) {
                                return [];
                            }
                            return [{ documentUrl: 'chrome-extension://id/offscreen/other.html' }];
                        }
                    },
                    offscreen: {
                        createDocument: async () => {
                            created += 1;
                        }
                    }
                }
            }
        });

        await ext.shared.offlineStore.ensureOffscreen();
        assert.deepEqual(Array.from(filters[0]?.documentUrls || []), [targetUrl], 'getContexts must scope lookup to offscreen/engine.html');
        assert.equal(created, 1, 'unrelated offscreen document must not suppress creating engine.html');
    });

    await runTest('offlineStore: fetchBuffer passes AbortSignal to fetch for timeout/abort safety', async () => {
        let seenInit = null;
        const { ext } = loadScripts(['shared/offline-store.js'], {
            globals: {
                fetch: async (_url, init) => {
                    seenInit = init;
                    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) };
                }
            }
        });

        await ext.shared.offlineStore.fetchBuffer('https://example.test/model.bin');
        assert.ok(seenInit?.signal && typeof seenInit.signal.aborted === 'boolean', 'fetch must receive an AbortSignal');
    });

    await runTest('offlineStore: gunzipIfNeeded enforces decompressed size ceiling before returning', async () => {
        const { ext } = loadScripts(['shared/offline-store.js']);
        const payload = Buffer.alloc(4096, 0x41);
        const compressed = zlib.gzipSync(payload);
        const gzBuffer = compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength);

        await assert.rejects(
            () => ext.shared.offlineStore.gunzipIfNeeded(gzBuffer, true, 1024),
            /quá lớn|size|limit|ceiling|max/i,
            'gunzipIfNeeded must reject decompressed output exceeding maxBytes'
        );
    });

    // ============================================================================
    // 2. background/offline-translation.js
    // ============================================================================
    await runTest('offlineTranslation: ensureSwRuntime deduplicates concurrent calls via a single memoized promise', async () => {
        let releaseGlue;
        let glueCallCount = 0;
        const glueGate = new Promise((resolve) => {
            releaseGlue = resolve;
        });
        let createObjectUrlCalls = 0;
        let importScriptsCalls = 0;
        const importedUrls = [];
        const { Module } = createFakeModuleTracker();

        const { ext, sandbox } = loadScripts(['background/offline-translation.js'], {
            shared: {
                offlineStore: {
                    MODEL_CONFIG: {},
                    idbGet: async (key) => {
                        // Call 1 = isReady() check for first tryTranslate; call 2 = first ensureSwRuntime (pause it);
                        // subsequent calls (startDownload pin check + second ensureSwRuntime) resolve immediately.
                        if (key === 'engine.wasm') {
                            glueCallCount += 1;
                            if (glueCallCount === 2) return glueGate;
                            return new Uint8Array([7]);
                        }
                        return readyIdbGet(key);
                    },
                    idbPut: async () => {},
                    idbDelete: async () => {},
                    sha256Hex: readySha256Hex,
                    gunzipIfNeeded: async (buf) => buf,
                    fetchBuffer: async () => new ArrayBuffer(0),
                    prepareAligned: (buf, Mod, align) => new Mod.AlignedMemory(buf.byteLength, align),
                    ensureOffscreen: async () => {},
                    sendToEngine: async () => ({ ok: false })
                }
            },
            globals: {
                WorkerGlobalScope: function WorkerGlobalScope() {},
                URL: Object.assign(function URLWrap(...args) {
                    return new URL(...args);
                }, {
                    createObjectURL: () => {
                        createObjectUrlCalls += 1;
                        return `blob:mock/${createObjectUrlCalls}`;
                    },
                    revokeObjectURL: () => {}
                }),
                importScripts: (url) => {
                    importScriptsCalls += 1;
                    importedUrls.push(url);
                    Object.assign(sandbox.self.Module, Module);
                    queueMicrotask(() => sandbox.self.Module.onRuntimeInitialized?.());
                },
                chrome: {
                    storage: { local: { get: async () => ({}), set: async () => {} } },
                    runtime: {
                        sendMessage: () => Promise.resolve(),
                        getURL: (p) => `chrome-extension://test/${p}`
                    }
                }
            }
        });

        const api = ext.background.offlineTranslation;
        const first = api.tryTranslate({ text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' });
        await flushMicrotasks();
        // startDownload completes immediately (all pins match) and clears swLoadPromises while first load is still suspended.
        await api.startDownload();
        const second = api.tryTranslate({ text: 'World', sourceLanguage: 'en', targetLanguage: 'vi' });
        await flushMicrotasks();
        releaseGlue(new Uint8Array([7]));

        const [r1, r2] = await withDeadline(Promise.all([first, second]), 500, 'concurrent sw runtime');
        assert.equal(r1, 'Xin chào');
        assert.equal(r2, 'Xin chào');
        assert.equal(createObjectUrlCalls, 0, 'packaged glue must load via extension URL, never a blob URL');
        assert.equal(importScriptsCalls, 1, 'concurrent ensureSwRuntime calls must invoke importScripts only once');
        assert.deepEqual(importedUrls, ['chrome-extension://test/offscreen/bergamot-translator-worker.js']);
    });

    await runTest('offlineTranslation: SW fallback fails cleanly when importScripts is unavailable', async () => {
        let createObjectUrlCalls = 0;
        const { ext } = loadScripts(['background/offline-translation.js'], {
            shared: {
                offlineStore: {
                    MODEL_CONFIG: {},
                    idbGet: readyIdbGet,
                    idbPut: async () => {},
                    idbDelete: async () => {},
                    sha256Hex: readySha256Hex,
                    gunzipIfNeeded: async (buf) => buf,
                    fetchBuffer: async () => new ArrayBuffer(0),
                    prepareAligned: () => null,
                    ensureOffscreen: async () => {},
                    sendToEngine: async () => ({ ok: false })
                }
            },
            globals: {
                URL: Object.assign(function URLWrap(...args) {
                    return new URL(...args);
                }, {
                    createObjectURL: () => {
                        createObjectUrlCalls += 1;
                        return 'blob:unsafe';
                    },
                    revokeObjectURL: () => {}
                }),
                chrome: {
                    storage: { local: { get: async () => ({}), set: async () => {} } },
                    runtime: {
                        sendMessage: () => Promise.resolve(),
                        getURL: (p) => `chrome-extension://test/${p}`
                    }
                }
            }
        });

        const result = await ext.background.offlineTranslation.tryTranslate({
            text: 'Hello',
            sourceLanguage: 'en',
            targetLanguage: 'vi'
        });
        const failure = ext.background.offlineTranslation.getLastFailure('en-vi');
        assert.equal(result, null);
        assert.equal(createObjectUrlCalls, 0, 'must not call URL.createObjectURL when importScripts is unavailable');
        assert.match(String(failure?.message || ''), /importScripts/);
        assert.doesNotMatch(String(failure?.message || ''), /ReferenceError/i);
    });

    await runTest('offlineTranslation: late init storage hydration does not overwrite live downloading status', async () => {
        let resolveSaved;
        const savedPromise = new Promise((resolve) => {
            resolveSaved = resolve;
        });
        let releaseFetch;
        const fetchGate = new Promise((resolve) => {
            releaseFetch = resolve;
        });

        const { ext } = loadScripts(['background/offline-translation.js'], {
            shared: {
                offlineStore: {
                    MODEL_CONFIG: {},
                    idbGet: async () => null,
                    idbPut: async () => {},
                    idbDelete: async () => {},
                    sha256Hex: async () => '',
                    gunzipIfNeeded: async (buf) => buf,
                    fetchBuffer: async () => fetchGate,
                    prepareAligned: () => null,
                    ensureOffscreen: async () => {},
                    sendToEngine: async () => ({ ok: false })
                }
            },
            globals: {
                chrome: {
                    storage: {
                        local: {
                            get: () => savedPromise,
                            set: async () => {}
                        }
                    },
                    runtime: { sendMessage: () => Promise.resolve(), getURL: (p) => `chrome-extension://test/${p}` }
                }
            }
        });

        const api = ext.background.offlineTranslation;
        const downloadPromise = api.startDownload();
        await flushMicrotasks();
        assert.equal((await api.getStatus()).status, 'downloading');

        // Stale hydration from previous SW session arrives after live download has begun.
        resolveSaved({ gestureOfflineTranslationState: { status: 'downloading', step: 0, label: 'stale', error: '' } });
        await flushMicrotasks();
        assert.equal((await api.getStatus()).status, 'downloading', 'stale hydration must not reset live download to idle');

        releaseFetch(new ArrayBuffer(0));
        await downloadPromise.catch(() => {});
    });

    await runTest('offlineTranslation: removeModel deletes SW WASM objects and resets status to idle', async () => {
        const { Module, deleted } = createFakeModuleTracker();
        const { ext, sandbox } = loadScripts(['background/offline-translation.js'], {
            shared: {
                offlineStore: {
                    MODEL_CONFIG: {},
                    idbGet: readyIdbGet,
                    idbPut: async () => {},
                    idbDelete: async () => {},
                    sha256Hex: readySha256Hex,
                    gunzipIfNeeded: async (buf) => buf,
                    fetchBuffer: async () => new ArrayBuffer(0),
                    prepareAligned: (buf, Mod, align) => new Mod.AlignedMemory(buf.byteLength, align),
                    ensureOffscreen: async () => {},
                    sendToEngine: async () => ({ ok: false })
                }
            },
            globals: {
                WorkerGlobalScope: function WorkerGlobalScope() {},
                URL: Object.assign(function URLWrap(...args) {
                    return new URL(...args);
                }, {
                    createObjectURL: () => 'blob:mock',
                    revokeObjectURL: () => {}
                }),
                importScripts: () => {
                    Object.assign(sandbox.self.Module, Module);
                    queueMicrotask(() => sandbox.self.Module.onRuntimeInitialized?.());
                },
                chrome: {
                    storage: { local: { get: async () => ({}), set: async () => {} } },
                    runtime: { sendMessage: () => Promise.resolve(), getURL: (p) => `chrome-extension://test/${p}` }
                }
            }
        });

        const api = ext.background.offlineTranslation;
        const translated = await api.tryTranslate({ text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' });
        assert.equal(translated, 'Xin chào');

        await api.removeModel();
        assert.equal(deleted.models, 1, 'removeModel must call .delete() on cached SW TranslationModel');
        assert.equal((await api.getStatus()).status, 'idle');
    });

    await runTest('offlineTranslation: cancelled download via removeModel does not broadcast error status', async () => {
        let rejectFetch;
        const fetchPromise = new Promise((_, reject) => {
            rejectFetch = reject;
        });
        const emittedStatuses = [];
        const { ext } = loadScripts(['background/offline-translation.js'], {
            shared: {
                offlineStore: {
                    MODEL_CONFIG: {},
                    idbGet: async () => null,
                    idbPut: async () => {},
                    idbDelete: async () => {},
                    sha256Hex: async () => '',
                    gunzipIfNeeded: async (buf) => buf,
                    fetchBuffer: () => fetchPromise,
                    prepareAligned: () => null,
                    ensureOffscreen: async () => {},
                    sendToEngine: async () => ({ ok: false })
                }
            },
            globals: {
                chrome: {
                    storage: { local: { get: async () => ({}), set: async () => {} } },
                    runtime: {
                        sendMessage: (msg) => {
                            if (msg?.type === 'gesture-ext/offline-state') {
                                emittedStatuses.push(msg.payload?.status);
                            }
                            return Promise.resolve();
                        }
                    }
                }
            }
        });

        const api = ext.background.offlineTranslation;
        const dl = api.startDownload();
        await flushMicrotasks();
        const rm = api.removeModel();
        rejectFetch(new Error('network abort during cancel'));
        await Promise.all([dl, rm]);

        assert.equal(emittedStatuses.includes('error'), false, `cancelled download must not emit error status: ${emittedStatuses}`);
        assert.equal((await api.getStatus()).status, 'idle');
    });

    await runTest('offlineTranslation: tryTranslate honors budgetMs up to 15s without 10s sendToEngine clamp inversion', async () => {
        const timers = createFakeTimers();
        const chromeMock = {
            storage: { local: { get: async () => ({}), set: async () => {} } },
            offscreen: { createDocument: async () => {} },
            runtime: {
                lastError: null,
                getURL: (p) => `chrome-extension://id/${p}`,
                getContexts: async () => [{ documentUrl: 'chrome-extension://id/offscreen/engine.html' }],
                sendMessage: (message, callback) => {
                    if (typeof callback !== 'function') return Promise.resolve();
                    if (message.type === 'offline-engine/load') {
                        timers.setTimeout(() => callback({ ok: true }), 10);
                        return;
                    }
                    if (message.type === 'offline-engine/translate') {
                        // Answer at 11000ms: inside budgetMs=12000, outside hardcoded 10000ms timeout.
                        timers.setTimeout(() => callback({ ok: true, text: 'Bản dịch chậm' }), 11000);
                        return;
                    }
                    callback({ ok: true });
                }
            }
        };

        const { ext: storeExt } = loadScripts(['shared/offline-store.js'], {
            globals: {
                chrome: chromeMock,
                setTimeout: timers.setTimeout,
                clearTimeout: timers.clearTimeout
            }
        });
        const { ext } = loadScripts(['background/offline-translation.js'], {
            shared: {
                offlineStore: {
                    ...storeExt.shared.offlineStore,
                    idbGet: readyIdbGet,
                    sha256Hex: readySha256Hex
                }
            },
            globals: {
                chrome: chromeMock,
                setTimeout: timers.setTimeout,
                clearTimeout: timers.clearTimeout
            }
        });

        const promise = ext.background.offlineTranslation.tryTranslate({
            text: 'Hello',
            sourceLanguage: 'en',
            targetLanguage: 'vi',
            budgetMs: 12000
        });
        // Flush init/pin checks and complete offline-engine/load (10ms) before advancing through translate (11000ms).
        await timers.advance(50);
        await timers.advance(11500);
        const result = await withDeadline(promise, 200, 'budgetMs 12000');
        assert.equal(result, 'Bản dịch chậm', `Expected translation at 11s within 12s budget, lastFailure=${JSON.stringify(ext.background.offlineTranslation.getLastFailure('en-vi'))}`);
    });

    // ============================================================================
    // 3. offscreen/engine.js
    // ============================================================================
    const createOffscreenHarness = ({
        idbGet = readyIdbGet,
        onScriptAppend,
        throwOnTranslationModel = false,
        timers = null
    } = {}) => {
        let listener = null;
        let translateCalls = 0;
        const headChildren = [];
        const { Module, deleted } = createFakeModuleTracker({ throwOnTranslationModel });
        const origTranslate = Module.BlockingService.prototype.translate;
        Module.BlockingService.prototype.translate = function (...args) {
            translateCalls += 1;
            return origTranslate.apply(this, args);
        };

        const sandbox = {
            GestureExtension: {
                shared: {
                    offlineStore: {
                        MODEL_CONFIG: {},
                        idbGet,
                        prepareAligned: (buf, Mod, align) => new Mod.AlignedMemory(buf.byteLength, align)
                    }
                }
            },
            Module,
            console: { log: () => {}, warn: () => {}, error: () => {} },
            setTimeout: timers
                ? timers.setTimeout
                : (fn, ms) => {
                      const id = setTimeout(fn, ms);
                      id.unref?.();
                      return id;
                  },
            clearTimeout: timers ? timers.clearTimeout : clearTimeout,
            chrome: {
                runtime: {
                    id: 'ext-id',
                    sendMessage: () => Promise.resolve(),
                    onMessage: {
                        addListener: (fn) => {
                            listener = fn;
                        }
                    }
                }
            },
            document: {
                createElement: (tag) => {
                    const el = {
                        tagName: tag.toUpperCase(),
                        src: '',
                        onerror: null,
                        remove() {
                            const idx = headChildren.indexOf(el);
                            if (idx >= 0) headChildren.splice(idx, 1);
                        }
                    };
                    return el;
                },
                head: {
                    children: headChildren,
                    appendChild(el) {
                        headChildren.push(el);
                        onScriptAppend?.(el, sandbox, Module);
                    }
                }
            }
        };
        sandbox.globalThis = sandbox;
        sandbox.self = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'offscreen/engine.js'), 'utf8'), sandbox, { filename: 'offscreen/engine.js' });

        const send = (message) =>
            new Promise((resolve) => {
                listener(message, { id: 'ext-id' }, resolve);
            });

        return { send, headChildren, deleted, getTranslateCalls: () => translateCalls };
    };

    await runTest('offscreen engine: rejects invalid and oversized text payloads in translate', async () => {
        const harness = createOffscreenHarness({
            onScriptAppend: (_el, sandbox, Module) => {
                Object.assign(sandbox.self.Module, Module);
                queueMicrotask(() => sandbox.self.Module.onRuntimeInitialized?.());
            }
        });

        const invalidRes = await harness.send({
            type: 'offline-engine/translate',
            payload: { pair: 'en-vi', text: { bad: true } }
        });
        assert.equal(invalidRes.ok, false, 'non-string text must be rejected');

        const hugeRes = await harness.send({
            type: 'offline-engine/translate',
            payload: { pair: 'en-vi', text: 'a'.repeat(100_000) }
        });
        assert.equal(hugeRes.ok, false, 'oversized text must be rejected');
        assert.equal(harness.getTranslateCalls(), 0, 'invalid/oversized text must never reach WASM translate');
    });

    await runTest('offscreen engine: removes failed script element on onerror so retry does not duplicate tags', async () => {
        let attempt = 0;
        const harness = createOffscreenHarness({
            onScriptAppend: (el, sandbox, Module) => {
                attempt += 1;
                if (attempt === 1) {
                    queueMicrotask(() => el.onerror?.());
                } else {
                    Object.assign(sandbox.self.Module, Module);
                    queueMicrotask(() => sandbox.self.Module.onRuntimeInitialized?.());
                }
            }
        });

        const first = await harness.send({ type: 'offline-engine/load', payload: { pair: 'en-vi' } });
        assert.equal(first.ok, false);
        assert.equal(harness.headChildren.length, 0, 'failed <script> must be removed from document.head');

        const second = await harness.send({ type: 'offline-engine/load', payload: { pair: 'en-vi' } });
        assert.equal(second.ok, true);
        assert.equal(harness.headChildren.length, 1, 'retry must leave only one <script> tag in document.head');
    });

    await runTest('offscreen engine: removes script element on init timeout', async () => {
        const timers = createFakeTimers();
        const harness = createOffscreenHarness({ timers });

        const loadPromise = harness.send({ type: 'offline-engine/load', payload: { pair: 'en-vi' } });
        await flushMicrotasks();
        assert.equal(harness.headChildren.length, 1);

        await timers.advance(30000);
        const res = await withDeadline(loadPromise, 200, 'script timeout');
        assert.equal(res.ok, false);
        assert.equal(harness.headChildren.length, 0, 'timed-out <script> must be removed from document.head');
    });

    await runTest('offscreen engine: deletes alignedModel, alignedShortlist, alignedVocabs when TranslationModel fails', async () => {
        const harness = createOffscreenHarness({
            throwOnTranslationModel: true,
            onScriptAppend: (_el, sandbox, Module) => {
                Object.assign(sandbox.self.Module, Module);
                queueMicrotask(() => sandbox.self.Module.onRuntimeInitialized?.());
            }
        });

        const res = await harness.send({ type: 'offline-engine/load', payload: { pair: 'en-vi' } });
        assert.equal(res.ok, false);
        assert.equal(harness.deleted.alignedMemories, 3, 'model, shortlist and vocab AlignedMemory must be deleted');
        assert.equal(harness.deleted.alignedLists, 1, 'alignedVocabs list must be deleted');
    });

    // ============================================================================
    // 4. shared/translate-core.js
    // ============================================================================
    await runTest('translateCore: createMemoryCache evicts least-recently-used entry in Map order without exceeding maxSize', () => {
        const { ext } = loadScripts(['shared/translate-core.js']);
        const cache = ext.shared.translateCore.createMemoryCache({ maxSize: 2 });

        cache.set('a', { result: '1', ts: 10 });
        cache.set('b', { result: '2', ts: 10 });
        assert.equal(cache.get('a')?.result, '1'); // Touch 'a' so 'b' becomes oldest.
        cache.set('c', { result: '3', ts: 10 });

        assert.equal(cache.get('a')?.result, '1', 'recently accessed entry must stay cached');
        assert.equal(cache.get('b'), undefined, 'least-recently-used entry must be evicted');
        assert.equal(cache.get('c')?.result, '3');
    });

    await runTest('translateCore: translateDetailed isolates cache entries by provider, targetLanguage and sourceLanguage', async () => {
        const { ext } = loadScripts(['shared/translate-core.js']);
        const core = ext.shared.translateCore;
        const calls = [];
        ext.shared.messaging = {
            sendRuntimeMessage: async (_type, payload) => {
                calls.push(payload);
                return {
                    translatedText: `${payload.provider}|${payload.sourceLanguage || 'auto'}|${payload.targetLanguage}`,
                    provider: payload.provider,
                    sourceLanguage: payload.sourceLanguage || 'auto',
                    targetLanguage: payload.targetLanguage
                };
            }
        };

        const cache = core.createMemoryCache({ maxSize: 10 });
        const r1 = await core.translateDetailed('Hello', { cache, provider: 'google', sourceLanguage: 'en', targetLanguage: 'vi' });
        const r2 = await core.translateDetailed('Hello', { cache, provider: 'mymemory', sourceLanguage: 'en', targetLanguage: 'vi' });
        const r3 = await core.translateDetailed('Hello', { cache, provider: 'google', sourceLanguage: 'en', targetLanguage: 'fr' });

        assert.equal(calls.length, 3, 'different provider/targetLanguage must not share cache entry');
        assert.equal(r1.translatedText, 'google|en|vi');
        assert.equal(r2.translatedText, 'mymemory|en|vi');
        assert.equal(r3.translatedText, 'google|en|fr');
    });

    // ============================================================================
    // 5. shared/ocr-core.js
    // ============================================================================
    await runTest('ocrCore: non-string response.text with ok:true fails cleanly without TypeError', async () => {
        const warns = [];
        const toasts = [];
        let copyCalls = 0;
        const { ext } = loadScripts(['shared/ocr-core.js'], {
            globals: {
                console: {
                    log: () => {},
                    warn: (...args) => warns.push(args),
                    error: () => {}
                }
            },
            shared: {
                messaging: {
                    sendRuntimeMessage: async () => ({ ok: true, text: null })
                },
                toastCore: {
                    createToast: (msg) => toasts.push(msg)
                },
                domUtils: {
                    copyText: async () => {
                        copyCalls += 1;
                        return true;
                    }
                }
            }
        });

        await ext.shared.ocrCore.extractText('https://example.test/a.png', 10, 20);
        assert.equal(copyCalls, 0);
        assert.equal(
            warns.some((args) => args.some((arg) => arg instanceof TypeError || /TypeError/.test(String(arg)))),
            false,
            'must not throw/catch a TypeError when response.text is not a string'
        );
        assert.ok(toasts.length >= 2, 'must show a user-facing status toast');
    });

    // ============================================================================
    // 6. shared/lang-detect.js
    // ============================================================================
    await runTest('langDetect: detects NFD decomposed Vietnamese sentences', () => {
        const { ext } = loadScripts(['shared/lang-detect.js']);
        const { isMostlyVietnamese } = ext.shared.langDetect;

        assert.equal(isMostlyVietnamese('Tôi là sinh viên'.normalize('NFD')), true);
        assert.equal(isMostlyVietnamese('Bệnh nhân giảm triệu chứng'.normalize('NFD')), true);
    });

    await runTest('langDetect: detects Vietnamese sentences using only à, â, ê, ô, ẽ diacritics', () => {
        const { ext } = loadScripts(['shared/lang-detect.js']);
        const { isMostlyVietnamese } = ext.shared.langDetect;

        assert.equal(isMostlyVietnamese('Tôi là sinh viên'), true);
        assert.equal(isMostlyVietnamese('Tôi yêu em'), true);
        assert.equal(isMostlyVietnamese('Cô tên gì'), true);
    });

    await runTest('langDetect: does not falsely flag Romanian short text containing ă', () => {
        const { ext } = loadScripts(['shared/lang-detect.js']);
        const { isMostlyVietnamese } = ext.shared.langDetect;

        assert.equal(isMostlyVietnamese('o casă mică'), false);
        assert.equal(isMostlyVietnamese('Bună dimineața'), false);
    });

    await runTest('langDetect (invariant): does not falsely flag French short text containing là', () => {
        const { ext } = loadScripts(['shared/lang-detect.js']);
        const { isMostlyVietnamese } = ext.shared.langDetect;

        assert.equal(isMostlyVietnamese('Il est là'), false);
        assert.equal(isMostlyVietnamese('Crème brûlée à la française'), false);
    });

    // ============================================================================
    // 7. shared/selection-query.js & shared/selection-modifier.js
    // ============================================================================
    await runTest('selectionQuery: ignores readOnly and disabled input/textarea elements', () => {
        class MockElement {}
        class MockInput extends MockElement {}
        class MockTextArea extends MockElement {}
        const { ext } = loadScripts(['shared/selection-query.js'], {
            globals: { Element: MockElement, HTMLInputElement: MockInput, HTMLTextAreaElement: MockTextArea }
        });
        const { isEditableTarget } = ext.shared.selectionQuery;

        const roInput = Object.assign(new MockInput(), { type: 'text', readOnly: true, disabled: false });
        const disInput = Object.assign(new MockInput(), { type: 'text', readOnly: false, disabled: true });
        const roTa = Object.assign(new MockTextArea(), { readOnly: true, disabled: false });
        const disTa = Object.assign(new MockTextArea(), { readOnly: false, disabled: true });
        const okInput = Object.assign(new MockInput(), { type: 'text', readOnly: false, disabled: false });

        assert.equal(isEditableTarget(roInput), false);
        assert.equal(isEditableTarget(disInput), false);
        assert.equal(isEditableTarget(roTa), false);
        assert.equal(isEditableTarget(disTa), false);
        assert.equal(isEditableTarget(okInput), true);
    });

    await runTest('selectionQuery: respects nested contenteditable="false" and matches uppercase contenteditable="TRUE"', () => {
        class MockElement {
            constructor(attrs = {}, isCE = false, parent = null) {
                this.attrs = attrs;
                this.isContentEditable = isCE;
                this.parentElement = parent;
            }
            getAttribute(name) {
                return name in this.attrs ? this.attrs[name] : null;
            }
            closest(selector) {
                const matchesAttr = (el) => {
                    const ce = el.getAttribute('contenteditable');
                    if (ce === null) return false;
                    // Simulate real case-sensitive vs case-insensitive CSS selector matching.
                    if (/\[contenteditable="true"\s+i\]/i.test(selector)) {
                        return ce.toLowerCase() === 'true';
                    }
                    if (/\[contenteditable="plaintext-only"\s+i\]/i.test(selector)) {
                        return ce.toLowerCase() === 'plaintext-only';
                    }
                    if (/\[contenteditable="true"\]/.test(selector) && ce === 'true') return true;
                    if (/\[contenteditable=""\]/.test(selector) && ce === '') return true;
                    if (/\[contenteditable="plaintext-only"\]/.test(selector) && ce === 'plaintext-only') return true;
                    return false;
                };
                for (let cur = this; cur; cur = cur.parentElement) {
                    if (matchesAttr(cur)) return cur;
                }
                return null;
            }
        }
        class MockInput extends MockElement {}
        class MockTextArea extends MockElement {}

        const { ext } = loadScripts(['shared/selection-query.js'], {
            globals: { Element: MockElement, HTMLInputElement: MockInput, HTMLTextAreaElement: MockTextArea }
        });
        const { getEditableTarget } = ext.shared.selectionQuery;

        const outer = new MockElement({ contenteditable: 'true' }, true, null);
        const innerFalse = new MockElement({ contenteditable: 'false' }, false, outer);
        assert.equal(getEditableTarget(innerFalse), null, 'nested contenteditable="false" must not resolve to outer editor');

        const upper = new MockElement({ contenteditable: 'TRUE' }, true, null);
        assert.equal(getEditableTarget(upper), upper, 'uppercase contenteditable="TRUE" must be recognized');
    });

    await runTest('selectionModifier: does not dispatch duplicate input event after execCommand returns true on contenteditable', () => {
        const events = [];
        const textNode = { textContent: '' };
        const fakeRange = {
            cloneRange() {
                return this;
            },
            deleteContents() {},
            insertNode(n) {
                textNode.textContent = n.textContent;
            },
            setStartAfter() {},
            setEndAfter() {}
        };
        const fakeTarget = {
            isConnected: true,
            focus() {},
            dispatchEvent(ev) {
                events.push(ev.type);
            }
        };
        const { ext } = loadScripts(['shared/selection-modifier.js'], {
            shared: {
                selectionSnapshot: { isSelectionSnapshotCurrent: () => true }
            },
            globals: {
                Event: class {
                    constructor(type, opts) {
                        this.type = type;
                        this.opts = opts;
                    }
                },
                document: {
                    execCommand: () => true,
                    createTextNode: (v) => ({ textContent: v })
                },
                window: {
                    getSelection: () => ({
                        rangeCount: 1,
                        removeAllRanges() {},
                        addRange() {},
                        getRangeAt: () => fakeRange
                    })
                }
            }
        });

        const ok = ext.shared.selectionModifier.replaceSelectionSnapshot(
            { kind: 'contenteditable', target: fakeTarget, range: fakeRange, text: 'cũ' },
            'mới'
        );
        assert.equal(ok, true);
        assert.deepEqual(events, [], 'execCommand insertText already emits input event natively');
    });

    await runTest('selectionModifier: respects maxLength on direct value fallback when execCommand returns false', () => {
        const events = [];
        const target = {
            isConnected: true,
            value: 'abc',
            maxLength: 5,
            selectionStart: 0,
            selectionEnd: 3,
            focus() {},
            setSelectionRange(s, e) {
                this.selectionStart = s;
                this.selectionEnd = e;
            },
            dispatchEvent(ev) {
                events.push(ev.type);
            }
        };
        const { ext } = loadScripts(['shared/selection-modifier.js'], {
            shared: {
                selectionSnapshot: { isSelectionSnapshotCurrent: () => true }
            },
            globals: {
                Event: class {
                    constructor(type, opts) {
                        this.type = type;
                        this.opts = opts;
                    }
                },
                document: {
                    execCommand: () => false
                },
                window: {}
            }
        });

        const ok = ext.shared.selectionModifier.replaceSelectionSnapshot(
            { kind: 'text-control', target, start: 0, end: 3, text: 'abc' },
            'abcdefg'
        );
        assert.equal(ok, true);
        assert.equal(target.value, 'abcde', 'fallback value assignment must respect target.maxLength');
        assert.equal(target.selectionEnd, 5);
        assert.deepEqual(events, ['input', 'change']);
    });
};
