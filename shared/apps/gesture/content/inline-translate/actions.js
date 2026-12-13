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
        const controllers = new Map();
        // Tăng mỗi lần clear(): finally của request cũ không được xoá inFlight của request mới.
        let generation = 0;
        const keyOf = (source, { provider = '', targetLanguage = '' }) => `${provider}|${targetLanguage}|${source}`;

        const peek = (text, options = {}) => {
            const cached = cache.get(keyOf(String(text || '').trim(), options));
            return cached?.result && Date.now() - cached.ts < ttlMs ? cached.result : '';
        };

        const translate = (text, options = {}) => {
            const source = String(text || '').trim();
            if (!source) return Promise.reject(new Error('Không có nội dung để dịch'));
            const cached = peek(source, options);
            if (cached) return Promise.resolve(cached);
            const key = keyOf(source, options);
            if (inFlight.has(key)) return inFlight.get(key);

            const requestGeneration = generation;
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const callerSignal = options.signal;
            const onCallerAbort = () => controller?.abort(callerSignal?.reason);
            if (callerSignal?.aborted) controller?.abort(callerSignal.reason);
            else if (callerSignal && controller) callerSignal.addEventListener?.('abort', onCallerAbort, { once: true });
            if (controller) controllers.set(key, controller);

            let request;
            request = translateDetailed(source, {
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
                    callerSignal?.removeEventListener?.('abort', onCallerAbort);
                    // Chỉ xoá đúng entry của chính request này — entry mới cùng key (sau clear) giữ nguyên.
                    if (inFlight.get(key) === request && requestGeneration === generation) {
                        inFlight.delete(key);
                        controllers.delete(key);
                    }
                });
            inFlight.set(key, request);
            return request;
        };

        return {
            peek,
            translate,
            clear() {
                generation += 1;
                cache.clear();
                for (const controller of controllers.values()) {
                    try {
                        controller.abort();
                    } catch {
                        // AbortController của môi trường khác
                    }
                }
                controllers.clear();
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
