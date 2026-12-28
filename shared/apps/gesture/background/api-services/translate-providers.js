(() => {
    const ext = globalThis.GestureExtension;
    const utils = ext.background.translateUtils;

    const buildMyMemoryEndpoint = (endpoint) => {
        return utils.resolveProviderEndpoint(endpoint, 'https://api.mymemory.translated.net/get');
    };

    const buildDeepLEndpoint = (endpoint) => {
        return utils.resolveProviderEndpoint(endpoint, 'https://api-free.deepl.com/v2/translate');
    };

    const translateWithMyMemoryChunk = async (text, sourceLanguage, targetLanguage, providerSettings, signal) => {
        const url = new URL(buildMyMemoryEndpoint(providerSettings.endpoint));
        // MyMemory không nhận 'auto' trong langpair
        const langpairSource = !sourceLanguage || sourceLanguage === 'auto' ? 'en' : sourceLanguage;
        // MyMemory chặn q > 500 bytes server-side → tự chia nhỏ theo byte
        const chunks = utils.splitTranslateTextByBytesDetailed(text, utils.MYMEMORY_CHUNK_LIMIT_BYTES);
        const translated = [];
        for (const chunk of chunks) {
            utils.throwIfAborted(signal);
            url.searchParams.set('q', chunk.text);
            url.searchParams.set('langpair', `${langpairSource}|${targetLanguage}`);
            // Manual redirects with per-hop public-https revalidation ('follow' could
            // bounce the request to an internal host). See translate-utils.
            const fetchValidated = utils.fetchWithRedirectValidation;
            if (!fetchValidated) throw new Error('Redirect-validated fetch unavailable');
            const response = await fetchValidated(
                url.toString(),
                {
                    method: 'GET',
                    ...(signal ? { signal } : {})
                },
                utils.TRANSLATE_API_TIMEOUT_MS,
                'MyMemory request timed out'
            );
            if (!response.ok) {
                throw new Error(`MyMemory HTTP ${response.status}`);
            }
            const data = await response.json();
            const part = utils.parseMyMemoryResponse(data);
            if (!part) {
                throw new Error('MyMemory returned empty translation');
            }
            translated.push(part);
        }
        return utils.joinTranslatedChunks(translated, chunks);
    };

    const sanitizeHeaderValue = globalThis.sanitizeHeaderValue || ((val) => String(val || '').trim());

    const translateDeepLChunk = async (text, sourceLanguage, targetLanguage, providerSettings, signal) => {
        const apiKey = sanitizeHeaderValue(providerSettings.apiKey);
        if (!apiKey) {
            throw new Error('DeepL requires API key');
        }

        const fetchValidated = utils.fetchWithRedirectValidation;
        if (!fetchValidated) throw new Error('Redirect-validated fetch unavailable');
        const response = await fetchValidated(
            buildDeepLEndpoint(providerSettings.endpoint),
            {
                method: 'POST',
                headers: {
                    Authorization: `DeepL-Auth-Key ${apiKey}`,
                    'Content-Type': 'application/json'
                },
                ...(signal ? { signal } : {}),
                body: JSON.stringify({
                    text: [text],
                    // Bỏ source_lang khi chưa biết nguồn: DeepL tự nhận diện
                    ...(sourceLanguage && sourceLanguage !== 'auto' ? { source_lang: sourceLanguage.toUpperCase() } : {}),
                    target_lang: targetLanguage.toUpperCase()
                })
            },
            utils.TRANSLATE_API_TIMEOUT_MS,
            'DeepL request timed out'
        );
        if (!response.ok) {
            throw new Error(`DeepL HTTP ${response.status}`);
        }
        const data = await response.json();
        const translated = String(data?.translations?.[0]?.text || '').trim();
        if (!translated) {
            throw new Error('DeepL returned empty translation');
        }
        return translated;
    };

    const translateWithDeepL = async (text, sourceLanguage, targetLanguage, providerSettings, signal) => {
        // Chia chunk tuần tự như Google để text dài không bị từ chối/cắt ở DeepL.
        const chunks = utils.splitTranslateTextDetailed(text);
        const translated = [];
        for (const chunk of chunks) {
            utils.throwIfAborted(signal);
            translated.push(await translateDeepLChunk(chunk.text, sourceLanguage, targetLanguage, providerSettings, signal));
        }
        return utils.joinTranslatedChunks(translated, chunks);
    };

    ext.background.translateProviders = {
        translateWithMyMemoryChunk,
        translateWithDeepL
    };
})();
