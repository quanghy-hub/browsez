(() => {
    const ext = globalThis.GestureExtension;

    const createMemoryCache = ({ maxSize = 200, ttlMs = Infinity } = {}) => {
        const store = new Map();
        const trim = () => {
            while (store.size > maxSize) {
                const oldestKey = store.keys().next().value;
                store.delete(oldestKey);
            }
        };
        return {
            get(key) {
                if (!store.has(key)) return undefined;
                const entry = store.get(key);
                // TTL-aware: an expired entry is a miss (and evicted), not a stale hit.
                // Default Infinity keeps existing callers that gate by age themselves unchanged.
                if (Number.isFinite(ttlMs) && Number.isFinite(entry?.ts) && Date.now() - entry.ts > ttlMs) {
                    store.delete(key);
                    return undefined;
                }
                store.delete(key);
                store.set(key, entry);
                return entry;
            },
            set(key, value) {
                if (store.has(key)) store.delete(key);
                store.set(key, { ...value, ts: value?.ts ?? Date.now() });
                trim();
            },
            delete(key) {
                store.delete(key);
            },
            clear() {
                store.clear();
            }
        };
    };

    const sendRuntimeMessage = (type, payload = {}) => ext.shared.messaging.sendRuntimeMessage(type, payload, { unwrapResult: true });

    const createAbortError = (signal) => {
        const reason = signal?.reason;
        if (reason instanceof Error) return reason;
        const error = new Error(reason?.message || 'Translation aborted');
        error.name = 'AbortError';
        return error;
    };

    const throwIfAborted = (signal) => {
        if (signal?.aborted) throw createAbortError(signal);
    };

    /**
     * @param {string} text
     * @param {TranslateOptions} [options]
     */
    const translateDetailed = async (
        text,
        { cache, cacheTtlMs, provider, targetLanguage, cleanResult = false, offlineBudgetMs, sourceLanguage, signal } = {}
    ) => {
        throwIfAborted(signal);
        const key = String(text || '').trim();
        if (!key) {
            return {
                text: '',
                translatedText: '',
                provider: provider || '',
                sourceLanguage: 'auto',
                targetLanguage: targetLanguage || '',
                fallbackReason: '',
                error: ''
            };
        }

        const cacheKey = `${provider || ''}|${sourceLanguage || 'auto'}|${targetLanguage || ''}|${key}`;

        if (cache) {
            const cached = cache.get(cacheKey);
            // Direct consumers may pass cacheTtlMs: honour entry age here too, not only
            // caches created with ttlMs or callers that peek-check themselves.
            const cacheExpired =
                cached?.result &&
                Number.isFinite(cacheTtlMs) &&
                Number.isFinite(cached.ts) &&
                Date.now() - cached.ts > cacheTtlMs;
            if (cacheExpired) {
                try {
                    cache.delete?.(cacheKey);
                } catch {
                    // Cache không có delete: entry hết hạn chỉ bị bỏ qua ở lượt này.
                }
            }
            if (cached?.result && !cacheExpired) {
                return {
                    text: key,
                    translatedText: cached.result,
                    provider: cached.provider || provider || '',
                    sourceLanguage: cached.sourceLanguage || 'auto',
                    targetLanguage: cached.targetLanguage || targetLanguage || '',
                    fallbackReason: cached.fallbackReason || '',
                    error: ''
                };
            }
        }

        // chrome.runtime không truyền AbortSignal qua message được: đua với tín hiệu huỷ ở phía
        // content để đóng khung dịch dừng chờ ngay; background tự áp tổng deadline của nó.
        const request = sendRuntimeMessage('gesture-ext/translate-text', {
            text: key,
            ...(provider ? { provider } : {}),
            ...(targetLanguage ? { targetLanguage } : {}),
            ...(sourceLanguage ? { sourceLanguage } : {}),
            ...(Number.isFinite(offlineBudgetMs) ? { offlineBudgetMs } : {})
        });
        /** @type {any} */
        let payload;
        if (signal) {
            let onAbort;
            const aborted = new Promise((_, reject) => {
                onAbort = () => reject(createAbortError(signal));
                if (signal.aborted) onAbort();
                else signal.addEventListener?.('abort', onAbort, { once: true });
            });
            try {
                payload = await Promise.race([request, aborted]);
            } finally {
                signal.removeEventListener?.('abort', onAbort);
            }
        } else {
            payload = await request;
        }
        throwIfAborted(signal);

        let result = payload?.translatedText ?? '';

        // Chỉ bỏ khoảng trắng và ký tự vô hình ở hai đầu; dấu câu và ký hiệu (?, %, C#) giữ nguyên
        if (cleanResult && result) {
            result = String(result)
                .replace(/^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu, '')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        }

        if (cache && result) {
            cache.set(cacheKey, {
                result,
                provider: payload?.provider || provider || '',
                sourceLanguage: payload?.sourceLanguage || 'auto',
                targetLanguage: payload?.targetLanguage || targetLanguage || '',
                fallbackReason: payload?.fallbackReason || '',
                ts: Date.now()
            });
        }

        return {
            text: key,
            translatedText: result,
            provider: payload?.provider || provider || '',
            sourceLanguage: payload?.sourceLanguage || 'auto',
            targetLanguage: payload?.targetLanguage || targetLanguage || '',
            fallbackReason: payload?.fallbackReason || '',
            error: result ? '' : 'Không có nội dung dịch trả về'
        };
    };

    const translate = async (text, options = {}) => {
        const result = await translateDetailed(text, options);
        return result.translatedText || '';
    };

    ext.shared.translateCore = { createMemoryCache, translate, translateDetailed };
})();
