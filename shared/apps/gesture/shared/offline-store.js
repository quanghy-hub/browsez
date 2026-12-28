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

    const DEFAULT_MAX_FETCH_BYTES = DEFAULT_MAX_DECOMPRESSED_BYTES;
    // timeoutMs là ngân sách TỔNG của toàn bộ lượt tải (kể cả lúc chờ chunk):
    // timer tổng không hẹn lại khi có chunk nên trickle-server (chunk cách nhau
    // < timeoutMs nhưng kéo dài vô hạn) vẫn bị dừng. Idle timer theo timeoutMs
    // cũ giữ lại làm lớp bảo vệ thứ hai: im lặng quá timeoutMs giữa hai chunk
    // cũng abort ngay cả khi caller truyền totalTimeoutMs dài hơn.
    // maxBytes (mặc định 128MB như gunzip) chặn ngay trong lúc streaming, không
    // chờ tới khi buffer đủ lớn mới phát hiện ở bước giải nén.
    async function fetchBuffer(url, { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, totalTimeoutMs, maxBytes = DEFAULT_MAX_FETCH_BYTES, signal, onProgress } = {}) {
        const totalBudgetMs = Number.isFinite(totalTimeoutMs) && totalTimeoutMs > 0 ? totalTimeoutMs : timeoutMs;
        const byteLimit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : Infinity;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timer = null;
        let totalTimer = null;
        let idleTimedOut = false;
        let totalTimedOut = false;
        const onAbort = () => controller?.abort(signal?.reason);
        const armIdleTimer = () => {
            if (!controller || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                idleTimedOut = true;
                controller.abort(new Error(`Fetch timeout sau ${timeoutMs}ms không có dữ liệu — ${url}`));
            }, timeoutMs);
        };
        if (controller) {
            if (signal?.aborted) {
                onAbort();
            } else if (signal) {
                signal.addEventListener?.('abort', onAbort, { once: true });
            }
            armIdleTimer();
            if (Number.isFinite(totalBudgetMs) && totalBudgetMs > 0) {
                totalTimer = setTimeout(() => {
                    totalTimedOut = true;
                    controller.abort(new Error(`Fetch timeout sau ${totalBudgetMs}ms quá hạn tổng — ${url}`));
                }, totalBudgetMs);
            }
        }
        const assertWithinLimit = (size) => {
            if (size > byteLimit) {
                throw new Error(`Dữ liệu tải quá lớn (vượt giới hạn ${byteLimit} bytes) — ${url}`);
            }
        };
        try {
            const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status} — ${url}`);
            }
            const declaredLength = Number(response.headers?.get?.('content-length'));
            const expectedTotal = Number.isFinite(declaredLength) && declaredLength > 0 ? declaredLength : 0;
            if (expectedTotal) assertWithinLimit(expectedTotal);
            if (!response.body?.getReader) {
                const buffer = await response.arrayBuffer();
                assertWithinLimit(buffer.byteLength);
                return buffer;
            }
            const reader = response.body.getReader();
            const chunks = [];
            let total = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    armIdleTimer();
                    total += value.byteLength;
                    if (total > byteLimit) {
                        await reader.cancel?.().catch(() => {});
                        assertWithinLimit(total);
                    }
                    chunks.push(value);
                    onProgress?.(total, expectedTotal || total);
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
        } catch (error) {
            if (totalTimedOut) {
                throw new Error(`Fetch timeout sau ${totalBudgetMs}ms quá hạn tổng — ${url}`, { cause: error });
            }
            if (idleTimedOut) {
                throw new Error(`Fetch timeout sau ${timeoutMs}ms không có dữ liệu — ${url}`, { cause: error });
            }
            throw error;
        } finally {
            if (timer) clearTimeout(timer);
            if (totalTimer) clearTimeout(totalTimer);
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
        const attempt = () =>
            new Promise((resolve, reject) => {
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
        return attempt().catch(async (error) => {
            // Offscreen chết giữa chừng (idle-close đua với ensureOffscreen): cổng
            // đóng ngay thay vì timeout. Tạo lại document rồi thử lại đúng một lần
            // (engine tự nạp lại model cho lệnh translate). Timeout/lỗi nghiệp vụ
            // không thử lại để tránh nhân đôi thời gian chờ.
            const message = String(error?.message || '');
            if (!/Could not establish connection|Receiving end does not exist|port closed|message port closed/i.test(message)) {
                throw error;
            }
            await ensureOffscreen().catch(() => {});
            return attempt();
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
