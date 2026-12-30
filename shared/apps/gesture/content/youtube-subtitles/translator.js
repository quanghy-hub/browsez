(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});
    // Trì hoãn truy cập shared/* tới lúc dùng: bundle phụ đề nạp trước bundle chính.
    const createMemoryCache = (...args) => ext.shared.translateCore.createMemoryCache(...args);
    const translateDetailed = (...args) => ext.shared.translateCore.translateDetailed(...args);
    const isMostlyVietnamese = (text) => ext.shared.langDetect.isMostlyVietnamese(text);

    // Cache lớn để chứa bản dịch prefetch của cả đoạn phía trước (phụ đề thủ
    // công của video dài có thể tới hàng trăm cue trong cửa sổ lookahead).
    // Cache + pending gắn với MỘT ngôn ngữ đích: đổi ngôn ngữ thì tạo mới cả
    // hai (request đang bay của ngôn ngữ cũ ghi vào cache cũ, không lẫn sang).
    const createCache = () => createMemoryCache({ maxSize: 5000 });
    let cache = null;
    const ensureCache = () => (cache ??= createCache());
    // Gom request trùng đang bay: prefetch và render live có thể yêu cầu cùng
    // một chuỗi trong cùng nhịp — chỉ gửi MỘT request lên provider.
    let pending = new Map();
    let cacheLanguage;
    // Tăng mỗi khi cache/pending bị thay (đổi ngôn ngữ đích): request đang bay của
    // thế hệ cũ không được trả về cho caller nữa, dù provider trả lời sau khi đã đổi.
    let generation = 0;
    // Bản dịch gần nhất đến từ model offline (chạy trên máy, không tốn quota/mạng) → prefetch được phép dịch cả video.
    let offlineActive = false;

    const setTargetLanguage = (language) => {
        const next = language || '';
        if (cacheLanguage === undefined) {
            cacheLanguage = next;
            return;
        }
        if (next === cacheLanguage) {
            return;
        }
        cacheLanguage = next;
        cache = createCache();
        pending = new Map();
        offlineActive = false;
        generation += 1;
    };

    const baseLang = (lang) =>
        String(lang || '')
            .toLowerCase()
            .split(/[-_]/)[0];

    // Ngôn ngữ của track phụ đề đang xem (controller đăng ký); rỗng nếu chưa biết.
    let sourceLanguageProvider = () => '';

    // Nguồn của một câu phụ đề, để background bỏ bước nhận diện và đi thẳng model offline:
    // 1. Biết ngôn ngữ của track thì dùng nó (video lồng tiếng Việt có track tiếng Việt, v.v.).
    // 2. Chưa biết: chữ Việt thì 'vi'; chữ Latin có từ tiếng Anh đặc trưng thì 'en'; còn lại trả ''
    //    (auto) để background tự nhận diện — KHÔNG mặc định mọi chữ Latin là tiếng Anh (Tây Ban Nha/
    //    Đức/Việt không dấu sẽ bị gửi và cache như tiếng Anh). Từ trùng nghĩa giữa các ngôn ngữ Latin
    //    (a, in, so, will...) cố ý không đưa vào danh sách.
    const ENGLISH_SIGNAL_WORDS = new Set([
        'hello', 'there', 'again', 'thanks', 'thank', 'please', 'welcome', 'sorry', 'goodbye', 'really', 'very', 'just',
        'today', 'tomorrow', 'yesterday', 'tonight', 'morning', 'afternoon', 'evening', 'friends', 'friend', 'world',
        'you', 'your', 'yours', 'she', 'they', 'them', 'their', 'this', 'that', 'these', 'those', 'here', 'what',
        'when', 'where', 'why', 'how', 'who', 'have', 'had', 'were', 'would', 'could', 'should', 'shall',
        'good', 'great', 'right', 'know', 'think', 'want', 'like', 'going', 'never', 'always', 'everyone', 'something',
        'nothing', 'everything', 'because', 'with', 'from', 'about', 'after', 'before', 'over', 'under'
    ]);
    const looksEnglish = (text) =>
        (String(text || '').toLowerCase().match(/\p{L}+/gu) || []).some((word) => ENGLISH_SIGNAL_WORDS.has(word));
    const resolveSourceLanguage = (text, targetLanguage) => {
        const hint = baseLang(sourceLanguageProvider());
        if (hint) return hint;
        if (isMostlyVietnamese(text)) return 'vi';
        if (baseLang(targetLanguage) === 'en') return '';
        return looksEnglish(text) ? 'en' : '';
    };

    const keyFor = (text, targetLanguage = cacheLanguage) => {
        const key = String(text || '').trim();
        if (!key) {
            return { key: '', sourceLanguage: '', cacheKey: '' };
        }
        const sourceLanguage = resolveSourceLanguage(key, targetLanguage);
        return { key, sourceLanguage, cacheKey: `${sourceLanguage}\u0000${key}` };
    };

    youtubeSubtitles.translator = {
        setTargetLanguage,
        setSourceLanguageProvider(provider) {
            sourceLanguageProvider = typeof provider === 'function' ? provider : () => '';
        },
        isOffline: () => offlineActive,
        clearCache() {
            cache = createCache();
            pending = new Map();
            offlineActive = false;
            generation += 1;
        },
        hasCached(text) {
            const { cacheKey } = keyFor(text);
            return !!cacheKey && !!ensureCache().get(cacheKey)?.result;
        },
        // Bản dịch đã có (thường do prefetch) để hiện ngay cùng câu gốc, không chờ request.
        getCached(text) {
            const { cacheKey } = keyFor(text);
            return (cacheKey && ensureCache().get(cacheKey)?.result) || '';
        },
        translateCaption(text, settings, options) {
            const rawKey = String(text || '').trim();
            if (!rawKey) {
                return Promise.resolve({ text: '', error: '' });
            }
            // Thiếu targetLang thì giữ cache/ngôn ngữ hiện tại, không xoá cả cache 5000 entry.
            if (settings?.targetLang != null) setTargetLanguage(settings.targetLang);
            const targetLanguage = settings?.targetLang;
            const { key, sourceLanguage, cacheKey } = keyFor(rawKey, targetLanguage);
            const cached = ensureCache().get(cacheKey);
            if (cached?.result) {
                return Promise.resolve({ text: cached.result, error: '' });
            }
            // Phụ đề đã bằng ngôn ngữ đích (video lồng tiếng Việt, đích tiếng Việt): không dịch, nhớ là "giống gốc"
            // để khung phụ đề chỉ hiện một dòng và prefetch không xếp lại câu này.
            if (sourceLanguage && sourceLanguage === baseLang(targetLanguage)) {
                ensureCache().set(cacheKey, { result: key });
                return Promise.resolve({ text: key, error: '' });
            }
            const signal = options?.signal || settings?.signal;
            let promise = pending.get(cacheKey);
            if (!promise) {
                const requestCache = ensureCache();
                const requestPending = pending;
                const requestGeneration = generation;
                const requestTargetLang = targetLanguage;
                promise = (async () => {
                    const isStale = () => requestGeneration !== generation || requestCache !== cache;
                    try {
                        const result = await translateDetailed(key, {
                            targetLanguage: requestTargetLang,
                            sourceLanguage,
                            ...(signal ? { signal } : {})
                        });
                        // Đổi ngôn ngữ đích hoặc xoá cache giữa chừng: bỏ bản dịch cũ, caller hiện câu gốc
                        // rồi nhịp render kế sẽ xin lại bằng ngôn ngữ/video mới.
                        if (isStale()) return { text: '', error: '' };
                        const translated = String(result?.translatedText || '').trim();
                        if (translated) {
                            requestCache.set(cacheKey, {
                                result: translated,
                                provider: result?.provider || '',
                                sourceLanguage: result?.sourceLanguage || sourceLanguage || 'auto',
                                targetLanguage: result?.targetLanguage || requestTargetLang || '',
                                fallbackReason: result?.fallbackReason || '',
                                ts: Date.now()
                            });
                            if (!signal?.aborted) {
                                offlineActive = result?.provider === 'bergamot-offline';
                            }
                            return { text: translated, error: '' };
                        }
                        if (!signal?.aborted) offlineActive = false;
                        return { text: '', error: result?.error || 'Lỗi dịch tạm thời, thử lại sau.' };
                    } catch (error) {
                        if (isStale()) return { text: '', error: '' };
                        if (!signal?.aborted) offlineActive = false;
                        return { text: '', error: String(error?.message || 'Lỗi dịch tạm thời, thử lại sau.') };
                    } finally {
                        requestPending.delete(cacheKey);
                    }
                })();
                requestPending.set(cacheKey, promise);
            }
            return promise;
        }
    };
})();
