// @ts-nocheck
/**
 * Helpers dùng chung cho các module offline (dịch Bergamot).
 *
 * - Tách IDB + giải nén + checksum ra một nơi để tránh copy lặp lại
 *   (background/offline-translation.js, offscreen/engine.js).
 * - SW và offscreen đều có thể dùng: SW nạp qua background/imports.js,
 *   offscreen nạp qua <script src="../shared/offline-store.js"> trong engine.html.
 */
(() => {
    const root = globalThis;
    root.GestureExtension = root.GestureExtension || {};
    const ext = root.GestureExtension;
    ext.shared = ext.shared || {};

    const IDB_NAME = 'gesture-offline-translate-v1';
    const IDB_STORE = 'files';

    let dbPromise = null;

    function openDb() {
        if (dbPromise) {
            return dbPromise;
        }
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(IDB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(IDB_STORE)) {
                    req.result.createObjectStore(IDB_STORE);
                }
            };
            req.onblocked = () => {
                dbPromise = null;
                reject(new Error('IndexedDB bị khoá'));
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => {
                    try {
                        db.close?.();
                    } catch {
                        // Bỏ qua lỗi đóng kết nối cũ.
                    }
                    dbPromise = null;
                };
                db.onclose = () => {
                    dbPromise = null;
                };
                resolve(db);
            };
            req.onerror = () => {
                dbPromise = null;
                reject(req.error);
            };
        });
        return dbPromise;
    }

    function idbGet(key) {
        return openDb().then(
            (db) =>
                new Promise((resolve, reject) => {
                    const tx = db.transaction(IDB_STORE, 'readonly');
                    const req = tx.objectStore(IDB_STORE).get(key);
                    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
                    tx.onerror = () => reject(tx.error || new Error('Transaction error'));
                    req.onsuccess = () => resolve(req.result || null);
                    req.onerror = () => reject(req.error);
                })
        );
    }

    function idbPut(key, buffer) {
        return openDb().then(
            (db) =>
                new Promise((resolve, reject) => {
                    const tx = db.transaction(IDB_STORE, 'readwrite');
                    tx.objectStore(IDB_STORE).put(buffer, key);
                    tx.oncomplete = () => resolve();
                    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
                    tx.onerror = () => reject(tx.error);
                })
        );
    }

    function idbDelete(key) {
        return openDb().then(
            (db) =>
                new Promise((resolve, reject) => {
                    const tx = db.transaction(IDB_STORE, 'readwrite');
                    tx.objectStore(IDB_STORE).delete(key);
                    tx.oncomplete = () => resolve();
                    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
                    tx.onerror = () => reject(tx.error);
                })
        );
    }

    async function sha256Hex(buffer) {
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        return Array.from(new Uint8Array(digest))
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
    }

    const DEFAULT_MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024;
    const DEFAULT_FETCH_TIMEOUT_MS = 60000;

    async function gunzipIfNeeded(buffer, isGz, maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES) {
        if (!isGz) {
            return buffer;
        }
        if (typeof DecompressionStream === 'undefined') {
            throw new Error('Trình duyệt không hỗ trợ DecompressionStream (cần Chromium ≥ 80)');
        }
        const stream = new Response(buffer).body.pipeThrough(new DecompressionStream('gzip'));
        const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : Infinity;
        if (!Number.isFinite(limit)) {
            return new Response(stream).arrayBuffer();
        }
        const reader = stream.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.byteLength;
                if (total > limit) {
                    await reader.cancel?.().catch(() => {});
                    throw new Error(`Dữ liệu giải nén quá lớn (vượt giới hạn ${limit} bytes)`);
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock?.();
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return out.buffer;
    }

    async function fetchBuffer(url, { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal } = {}) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timer = null;
        const onAbort = () => controller?.abort(signal?.reason);
        if (controller) {
            if (signal?.aborted) {
                onAbort();
            } else if (signal) {
                signal.addEventListener?.('abort', onAbort, { once: true });
            }
            if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
                timer = setTimeout(() => controller.abort(new Error(`Fetch timeout sau ${timeoutMs}ms — ${url}`)), timeoutMs);
            }
        }
        try {
            const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status} — ${url}`);
            }
            return await response.arrayBuffer();
        } finally {
            if (timer) clearTimeout(timer);
            signal?.removeEventListener?.('abort', onAbort);
        }
    }

    // ---- Bergamot decoder config (dùng chung SW fallback + offscreen) -----------
    const MODEL_CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
skip-cost: true
cpu-threads: 0
quiet: true
quiet-translation: true
gemm-precision: int8shiftAll
`;

    function prepareAligned(buffer, ModuleRef, alignment) {
        const mod = ModuleRef || globalThis.Module || self.Module;
        const byteArray = new Int8Array(buffer);
        const aligned = new mod.AlignedMemory(byteArray.byteLength, alignment);
        aligned.getByteArrayView().set(byteArray);
        return aligned;
    }

    // ---- Offscreen document lifecycle (dùng chung 2 background modules) -------
    let creatingOffscreen = null;

    async function hasOffscreen() {
        if (globalThis.BrowsezOffscreen?.hasOffscreenDocument) {
            return globalThis.BrowsezOffscreen.hasOffscreenDocument({ url: 'offscreen/engine.html' });
        }
        if (chrome.runtime.getContexts) {
            const targetUrl = chrome.runtime.getURL?.('offscreen/engine.html');
            const filter = targetUrl
                ? { contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [targetUrl] }
                : { contextTypes: ['OFFSCREEN_DOCUMENT'] };
            const contexts = await chrome.runtime.getContexts(filter);
            return contexts.length > 0;
        }
        const clients = await self.clients.matchAll({ includeUncontrolled: true });
        return clients.some((client) => client.url.includes('offscreen/engine.html'));
    }

    async function ensureOffscreen() {
        if (globalThis.BrowsezOffscreen?.ensureOffscreenDocument) {
            return globalThis.BrowsezOffscreen.ensureOffscreenDocument({
                url: 'offscreen/engine.html',
                reasons: ['WORKERS'],
                justification: 'Chạy mô hình dịch offline Bergamot WASM'
            });
        }
        if (await hasOffscreen()) {
            return;
        }
        creatingOffscreen =
            creatingOffscreen ||
            chrome.offscreen
                .createDocument({
                    url: 'offscreen/engine.html',
                    reasons: ['WORKERS'],
                    justification: 'Chạy mô hình dịch offline Bergamot WASM'
                })
                .catch((error) => {
                    if (!String(error?.message || '').includes('already exists')) {
                        throw error;
                    }
                })
                .finally(() => {
                    creatingOffscreen = null;
                });
        await creatingOffscreen;
    }

    function sendToEngine(type, payload, timeoutMs = 20000) {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Offline engine timeout')), timeoutMs);
            chrome.runtime.sendMessage({ type, payload }, (response) => {
                clearTimeout(timeout);
                const lastError = chrome.runtime.lastError;
                if (lastError) {
                    reject(new Error(lastError.message));
                    return;
                }
                if (!response || response.ok === false) {
                    reject(new Error(response?.error || 'Offline engine lỗi'));
                    return;
                }
                resolve(response);
            });
        });
    }

    ext.shared.offlineStore = {
        MODEL_CONFIG,
        idbGet,
        idbPut,
        idbDelete,
        sha256Hex,
        gunzipIfNeeded,
        fetchBuffer,
        prepareAligned,
        ensureOffscreen,
        sendToEngine
    };
})();
