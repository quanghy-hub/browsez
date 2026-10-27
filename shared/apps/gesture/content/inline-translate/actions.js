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
            const request = translateDetailed(source, {
                provider: options.provider || '',
                targetLanguage: options.targetLanguage || '',
                cleanResult: true,
                offlineBudgetMs: OFFLINE_BUDGET_MS
            })
                .then((result) => {
                    const translated = String(result?.translatedText || '').trim();
                    if (!translated) throw new Error(result?.error || 'Không có nội dung dịch trả về');
                    cache.set(key, { result: translated, ts: Date.now() });
                    return translated;
                })
                .finally(() => inFlight.delete(key));
            inFlight.set(key, request);
            return request;
        };

        return {
            peek,
            translate,
            clear() {
                cache.clear();
                inFlight.clear();
            }
        };
    };

    inlineTranslate.createActions = ({ getSettings }) => {
        const translator = inlineTranslate.createTranslator({ maxSize: 1000 });
        return {
            translateText: (text) => translator.translate(text, { provider: getSettings().provider }),
            clearCache: () => translator.clear()
        };
    };
})();
