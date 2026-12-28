(() => {
    const ext = globalThis.GestureExtension;
    const utils = ext.background.translateUtils;

    const GOOGLE_RETRY_COOLDOWN_MS = 2 * 60 * 1000;
    let googleCooldownUntil = 0;
    const SESSION_COOLDOWN_KEY = 'gesture_google_cooldown_until';

    // Chuỗi hoá toàn bộ thao tác Google (check cooldown → fetch → set cooldown):
    // nếu check chỉ là async rời, hai request song song cùng lọt qua trước khi cooldown kịp set.
    let googleOperationChain = Promise.resolve();
    const enqueueGoogleOperation = (operation) => {
        const run = googleOperationChain.then(operation, operation);
        googleOperationChain = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    };

    const isGoogleCooldownActive = async () => {
        if (Date.now() < googleCooldownUntil) return true;
        try {
            const storageApi = globalThis.chrome?.storage?.session || globalThis.chrome?.storage?.local;
            if (storageApi?.get) {
                const res = await new Promise((resolve) => {
                    let settled = false;
                    const done = (value) => {
                        if (!settled) {
                            settled = true;
                            resolve(value);
                        }
                    };
                    try {
                        const pending = storageApi.get([SESSION_COOLDOWN_KEY], done);
                        if (pending && typeof pending.then === 'function') {
                            pending.then(done, () => done(undefined));
                        } else if (!pending) {
                            queueMicrotask(() => done(undefined));
                        }
                    } catch {
                        done(undefined);
                    }
                });
                if (res?.[SESSION_COOLDOWN_KEY] && Date.now() < res[SESSION_COOLDOWN_KEY]) {
                    googleCooldownUntil = res[SESSION_COOLDOWN_KEY];
                    return true;
                }
            }
        } catch {
            // Storage session fallback
        }
        return false;
    };

    const setGoogleCooldown = async () => {
        googleCooldownUntil = Date.now() + GOOGLE_RETRY_COOLDOWN_MS;
        try {
            const storageApi = globalThis.chrome?.storage?.session || globalThis.chrome?.storage?.local;
            if (storageApi?.set) {
                // Đợi ghi xong (callback-style lẫn promise-style) trước khi throw/tiếp tục,
                // để request kế tiếp trong chuỗi thấy cooldown đã lưu.
                await new Promise((resolve) => {
                    let settled = false;
                    const done = () => {
                        if (!settled) {
                            settled = true;
                            resolve();
                        }
                    };
                    try {
                        const pending = storageApi.set({ [SESSION_COOLDOWN_KEY]: googleCooldownUntil }, done);
                        if (pending && typeof pending.then === 'function') {
                            pending.then(done, done);
                        } else if (!pending) {
                            // API callback-style không trả promise: callback ở trên sẽ resolve;
                            // nếu môi trường không gọi callback thì vẫn resolve ở microtask sau.
                            queueMicrotask(done);
                        }
                    } catch {
                        done();
                    }
                });
            }
        } catch {
            // Storage session fallback
        }
    };

    const getGoogleCooldownError = async () => {
        await isGoogleCooldownActive();
        const remainingMs = Math.max(0, googleCooldownUntil - Date.now());
        const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
        return new Error(`Google Translate đang tạm khóa, thử lại sau ${remainingSeconds}s`);
    };

    const isGoogleRateLimitError = (error) => {
        const message = String(error?.message || error || '').toLowerCase();
        return (
            message.includes('google translate http 429') ||
            message.includes('sorry') ||
            message.includes('unexpected content-type') ||
            message.includes('tạm khóa') ||
            message.includes('tam khoa')
        );
    };

    const getFriendlyTranslateError = (primaryError, fallbackError) => {
        if (isGoogleRateLimitError(primaryError)) {
            return `Google Translate đang bị giới hạn. Fallback cũng thất bại: ${String(fallbackError?.message || fallbackError || 'Unknown error')}`;
        }
        return String(
            fallbackError?.message || primaryError?.message || fallbackError || primaryError || 'Lỗi dịch tạm thời. Thử lại sau.'
        );
    };

    const buildGoogleEndpoint = (endpoint) => {
        return utils.resolveProviderEndpoint(endpoint, 'https://translate.googleapis.com/translate_a/single');
    };

    const translateGoogleChunkSerialized = async (text, targetLanguage, providerSettings, signal) => {
        utils.throwIfAborted(signal);
        if (await isGoogleCooldownActive()) {
            throw await getGoogleCooldownError();
        }
        utils.throwIfAborted(signal);

        const url = new URL(buildGoogleEndpoint(providerSettings.endpoint));
        url.searchParams.set('client', 'gtx');
        url.searchParams.set('sl', 'auto');
        url.searchParams.set('tl', targetLanguage);
        url.searchParams.set('dt', 't');

        const body = new URLSearchParams();
        body.set('q', text);

        // Lỗi mạng/timeout từ fetchWithTimeout lan truyền nguyên trạng, không set cooldown:
        // chỉ 429 hoặc phản hồi sorry/blocked rõ ràng mới khoá.
        // Manual redirects with per-hop public-https revalidation (a 'follow' redirect
        // could re-POST the body to an internal host). See translate-utils.
        const fetchValidated = utils.fetchWithRedirectValidation;
        if (!fetchValidated) throw new Error('Redirect-validated fetch unavailable');
        const response = await fetchValidated(
            url.toString(),
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
                },
                ...(signal ? { signal } : {}),
                body: body.toString()
            },
            utils.TRANSLATE_API_TIMEOUT_MS,
            'Google Translate request timed out'
        );

        if (!response.ok) {
            if (response.status === 429) {
                await setGoogleCooldown();
            }
            throw new Error(`Google Translate HTTP ${response.status}`);
        }
        const contentType = response.headers?.get?.('content-type') || '';
        if (contentType && !contentType.includes('application/json')) {
            let blocked;
            try {
                const bodyText = typeof response.text === 'function' ? await response.text() : '';
                blocked = /sorry|blocked|captcha|unusual traffic|too many requests/i.test(String(bodyText || ''));
            } catch {
                blocked = false;
            }
            if (blocked) {
                await setGoogleCooldown();
                throw new Error(`Google Translate sorry/blocked (unexpected content-type: ${contentType})`);
            }
            throw new Error(`Google Translate unexpected content-type: ${contentType || 'unknown'}`);
        }

        const data = await response.json();
        const translated = utils.parseGoogleTranslateResponse(data);
        if (!translated) {
            throw new Error('Google Translate returned empty translation');
        }
        return translated;
    };

    const translateWithGoogleChunk = (text, targetLanguage, providerSettings, signal) =>
        enqueueGoogleOperation(() => translateGoogleChunkSerialized(text, targetLanguage, providerSettings, signal));

    ext.background.translateGoogle = {
        getFriendlyTranslateError,
        translateWithGoogleChunk
    };
})();
