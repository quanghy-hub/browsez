(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});
    const { createMemoryCache, translateDetailed } = ext.shared.translateCore;

    // Inline translation is a user action, so the offline model gets time to answer before the request
    // falls back online (the background default is tuned for live subtitles).
    const OFFLINE_BUDGET_MS = 8000;
    const CACHE_TTL_MS = 30 * 60 * 1000;

    // Concurrent requests for the same text share one round trip, and results are reused for ttlMs.
    // Keys include provider and target language, so switching either never serves a stale translation.
    inlineTranslate.createTranslator = ({ maxSize = 500, ttlMs = CACHE_TTL_MS } = {}) => {
        const cache = createMemoryCache({ maxSize });
        const inFlight = new Map();
        // Tăng mỗi lần clear(): finally của request cũ không được xoá inFlight của request mới.
        let generation = 0;
        const keyOf = (source, { provider = '', targetLanguage = '' }) => `${provider}|${targetLanguage}|${source}`;

        const createAbortError = (signal) => {
            const reason = signal?.reason;
            if (reason instanceof Error) return reason;
            const error = new Error(reason?.message || 'Translation aborted');
            error.name = 'AbortError';
            return error;
        };

        const withCallerSignal = (key, entry, callerSignal) => {
            entry.waiters += 1;
            let settled = false;
            let onAbort;
            const release = (abortReason) => {
                if (settled) return;
                settled = true;
                callerSignal?.removeEventListener?.('abort', onAbort);
                entry.waiters -= 1;
                if (entry.waiters <= 0 && !entry.done) {
                    if (inFlight.get(key) === entry) {
                        inFlight.delete(key);
                    }
                    try {
                        entry.controller?.abort(abortReason);
                    } catch {
                        // AbortController của môi trường khác
                    }
                }
            };
            if (!callerSignal) {
                return entry.promise.finally(() => release());
            }
            return new Promise((resolve, reject) => {
                onAbort = () => {
                    release(callerSignal.reason);
                    reject(createAbortError(callerSignal));
                };
                if (callerSignal.aborted) {
                    onAbort();
                    return;
                }
                callerSignal.addEventListener?.('abort', onAbort, { once: true });
                entry.promise.then(
                    (value) => {
                        if (!settled) {
                            release();
                            resolve(value);
                        }
                    },
                    (error) => {
                        if (!settled) {
                            release();
                            reject(error);
                        }
                    }
                );
            });
        };

        const peek = (text, options = {}) => {
            const cached = cache.get(keyOf(String(text || '').trim(), options));
            return cached?.result && Date.now() - cached.ts < ttlMs ? cached.result : '';
        };

        const translate = (text, options = {}) => {
            const source = String(text || '').trim();
            if (!source) return Promise.reject(new Error('Không có nội dung để dịch'));
            if (options.signal?.aborted) return Promise.reject(createAbortError(options.signal));
            const cached = peek(source, options);
            if (cached) return Promise.resolve(cached);
            const key = keyOf(source, options);
            const existing = inFlight.get(key);
            if (existing) return withCallerSignal(key, existing, options.signal);

            const requestGeneration = generation;
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const entry = { controller, waiters: 0, done: false, promise: null };

            entry.promise = translateDetailed(source, {
                provider: options.provider || '',
                targetLanguage: options.targetLanguage || '',
                cleanResult: true,
                offlineBudgetMs: OFFLINE_BUDGET_MS,
                ...(controller ? { signal: controller.signal } : {})
            })
                .then((result) => {
                    const translated = String(result?.translatedText || '').trim();
                    if (!translated) throw new Error(result?.error || 'Không có nội dung dịch trả về');
                    // Kết quả trùng hệt văn bản gốc (tên riêng…) không giữ 30 phút trong cache:
                    // lần sau vẫn phải hỏi lại provider/cooldown có thể đã đổi.
                    // Request bị clear/huỷ giữa chừng cũng không được ghi đè cache mới.
                    if (translated !== source && requestGeneration === generation && !controller?.signal?.aborted) {
                        cache.set(key, { result: translated, ts: Date.now() });
                    }
                    return translated;
                })
                .finally(() => {
                    entry.done = true;
                    // Chỉ xoá đúng entry của chính request này — entry mới cùng key (sau clear) giữ nguyên.
                    if (inFlight.get(key) === entry && requestGeneration === generation) {
                        inFlight.delete(key);
                    }
                });
            inFlight.set(key, entry);
            return withCallerSignal(key, entry, options.signal);
        };

        return {
            peek,
            translate,
            clear() {
                generation += 1;
                cache.clear();
                for (const entry of inFlight.values()) {
                    entry.done = true;
                    try {
                        entry.controller?.abort();
                    } catch {
                        // AbortController của môi trường khác
                    }
                }
                inFlight.clear();
            }
        };
    };

    inlineTranslate.createActions = ({ getSettings }) => {
        const translator = inlineTranslate.createTranslator({ maxSize: 1000 });
        return {
            translateText: (text, options = {}) =>
                translator.translate(text, { provider: getSettings().provider, ...options }),
            clearCache: () => translator.clear()
        };
    };
})();
