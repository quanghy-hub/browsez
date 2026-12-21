(() => {
    const ext = globalThis.GestureExtension;
    const utils = ext.background.translateUtils;
    const google = ext.background.translateGoogle;
    const providers = ext.background.translateProviders;

    const getStoredConfig = () => ext.shared.storage.getConfig();

    const getProviderSettings = (config, serviceType, providerId) => {
        return config?.apiServices?.[serviceType]?.providers?.[providerId] || {};
    };

    const translateWithProvider = async (providerId, text, targetLanguage, config, { sourceLanguage = '', signal } = {}) => {
        const providerSettings = getProviderSettings(config, 'translate', providerId);
        if (providerSettings.enabled === false) {
            throw new Error(`${providerId} provider disabled`);
        }

        // Nguồn đã được handler CLD xác minh thì dùng thẳng, không nhận diện lại bằng heuristic yếu.
        const effectiveSourceLanguage = sourceLanguage || utils.detectSourceLanguage(text, targetLanguage);

        if (providerId === 'deepl') {
            return providers.translateWithDeepL(text, effectiveSourceLanguage, targetLanguage, providerSettings, signal);
        }

        if (providerId === 'mymemory') {
            return providers.translateWithMyMemoryChunk(text, effectiveSourceLanguage, targetLanguage, providerSettings, signal);
        }

        const chunks = utils.splitTranslateTextDetailed(text);
        const translated = [];
        for (const chunk of chunks) {
            utils.throwIfAborted(signal);
            translated.push(await google.translateWithGoogleChunk(chunk.text, targetLanguage, providerSettings, signal));
        }
        return utils.joinTranslatedChunks(translated, chunks);
    };

    const executeTranslate = async ({
        text,
        targetLanguage,
        provider,
        sourceLanguage = '',
        signal,
        timeoutMs,
        deadlineMs
    } = {}) => {
        let config;
        try {
            config = await getStoredConfig();
        } catch {
            config = null;
        }
        const translateConfig = config?.apiServices?.translate;
        if (!translateConfig?.providers || !translateConfig.activeProvider) {
            throw new Error('Translate provider config is missing');
        }
        const requestedProvider = provider && translateConfig.providers[provider] ? provider : '';
        const effectiveProvider = requestedProvider || translateConfig.activeProvider;
        const effectiveTargetLanguage = targetLanguage || utils.detectTargetLanguage(text);
        const verifiedSourceLanguage = sourceLanguage || '';

        // Tổng deadline cho toàn bộ lượt dịch (kể cả fallback): hết giờ thì huỷ chunk còn lại
        // thay vì nối tiếp timeout 30s cho từng chunk. Signal của caller cũng được gộp vào.
        const requestedTimeout = Number(timeoutMs ?? deadlineMs);
        const totalTimeoutMs =
            Number.isFinite(requestedTimeout) && requestedTimeout > 0
                ? requestedTimeout
                : utils.TRANSLATE_TOTAL_TIMEOUT_MS || 60000;
        const controller = new AbortController();
        let deadlineExceeded = false;
        const onCallerAbort = () => controller.abort(signal?.reason);
        if (signal?.aborted) {
            controller.abort(signal.reason);
        } else if (typeof signal?.addEventListener === 'function') {
            signal.addEventListener('abort', onCallerAbort, { once: true });
        }
        const timer = setTimeout(() => {
            deadlineExceeded = true;
            controller.abort();
        }, totalTimeoutMs);

        const timeoutError = (cause) => new Error(`Translation timed out after ${totalTimeoutMs}ms`, { cause });

        try {
            try {
                const translatedText = await translateWithProvider(effectiveProvider, text, effectiveTargetLanguage, config, {
                    sourceLanguage: verifiedSourceLanguage,
                    signal: controller.signal
                });
                return {
                    provider: effectiveProvider,
                    effectiveProvider,
                    ...(requestedProvider ? { requestedProvider } : {}),
                    translatedText,
                    ...(verifiedSourceLanguage ? { sourceLanguage: verifiedSourceLanguage } : {})
                };
            } catch (primaryError) {
                if (deadlineExceeded) {
                    throw timeoutError(primaryError);
                }
                if (controller.signal.aborted) {
                    throw primaryError;
                }
                const fallbackProvider = translateConfig.fallbackEnabled ? translateConfig.fallbackProvider : '';
                if (!fallbackProvider || fallbackProvider === effectiveProvider) {
                    throw primaryError;
                }
                try {
                    const translatedText = await translateWithProvider(fallbackProvider, text, effectiveTargetLanguage, config, {
                        sourceLanguage: verifiedSourceLanguage,
                        signal: controller.signal
                    });
                    return {
                        provider: fallbackProvider,
                        effectiveProvider: fallbackProvider,
                        ...(requestedProvider ? { requestedProvider } : {}),
                        translatedText,
                        fallbackReason: primaryError?.message || String(primaryError),
                        sourceLanguage: verifiedSourceLanguage || utils.detectSourceLanguage(text, effectiveTargetLanguage)
                    };
                } catch (fallbackError) {
                    if (deadlineExceeded) {
                        throw timeoutError(fallbackError);
                    }
                    if (controller.signal.aborted || fallbackError?.name === 'AbortError') {
                        throw fallbackError;
                    }
                    throw new Error(google.getFriendlyTranslateError(primaryError, fallbackError), { cause: fallbackError });
                }
            }
        } finally {
            clearTimeout(timer);
            if (typeof signal?.removeEventListener === 'function') {
                signal.removeEventListener('abort', onCallerAbort);
            }
        }
    };

    ext.background.translateApi = {
        detectTargetLanguage: utils.detectTargetLanguage,
        detectSourceLanguage: utils.detectSourceLanguage,
        splitTranslateText: utils.splitTranslateText,
        executeTranslate,
        fetchWithTimeout: utils.fetchWithTimeout // shared for OCR
    };
})();
