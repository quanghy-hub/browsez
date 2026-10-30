(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});
    const { createMemoryCache, translateDetailed } = ext.shared.translateCore;

    // Cache lớn để chứa bản dịch prefetch của cả đoạn phía trước (phụ đề thủ
    // công của video dài có thể tới hàng trăm cue trong cửa sổ lookahead).
    // Cache + pending gắn với MỘT ngôn ngữ đích: đổi ngôn ngữ thì tạo mới cả
    // hai (request đang bay của ngôn ngữ cũ ghi vào cache cũ, không lẫn sang).
    const createCache = () => createMemoryCache({ maxSize: 5000 });
    let cache = createCache();
    // Gom request trùng đang bay: prefetch và render live có thể yêu cầu cùng
    // một chuỗi trong cùng nhịp — chỉ gửi MỘT request lên provider.
    let pending = new Map();
    let cacheLanguage;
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
    };

    const baseLang = (lang) =>
        String(lang || '')
            .toLowerCase()
            .split(/[-_]/)[0];

    // Chữ riêng của tiếng Việt (fr/es/pt cũng có é, à, â… nên không tính các chữ đó).
    const VI_ACCENTED_WORD = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/iu;
    const VI_DISTINCT_WORD = /[đăơưạảặẳẵằắậẩẫầấẹẻẽệểễềếịỉĩọỏộổỗồốợởỡờớụủũựửữừứỳỵỷỹ]/iu;
    const isMostlyVietnamese = (text) => {
        const words = text.match(/\p{L}+/gu) || [];
        if (!words.length) return false;
        const accented = words.filter((word) => VI_ACCENTED_WORD.test(word)).length;
        return accented / words.length >= 0.3 && words.some((word) => VI_DISTINCT_WORD.test(word));
    };

    // Ngôn ngữ của track phụ đề đang xem (controller đăng ký); rỗng nếu chưa biết.
    let sourceLanguageProvider = () => '';

    // Nguồn của một câu phụ đề, để background bỏ bước nhận diện và đi thẳng model offline:
    // 1. Biết ngôn ngữ của track thì dùng nó (video lồng tiếng Việt có track tiếng Việt, v.v.).
    // 2. Chưa biết: chữ Việt thì 'vi'; chữ Latin khác mặc định tiếng Anh (trừ khi đích là tiếng Anh);
    //    chữ không phải Latin (Nhật, Nga...) để background tự quyết.
    const resolveSourceLanguage = (text, targetLanguage) => {
        const hint = baseLang(sourceLanguageProvider());
        if (hint) return hint;
        if (isMostlyVietnamese(text)) return 'vi';
        if (baseLang(targetLanguage) === 'en') return '';
        const letters = text.match(/\p{L}/gu) || [];
        const latin = text.match(/\p{Script=Latin}/gu) || [];
        return letters.length && latin.length >= letters.length * 0.9 ? 'en' : '';
    };

    youtubeSubtitles.translator = {
        setTargetLanguage,
        setSourceLanguageProvider(provider) {
            sourceLanguageProvider = typeof provider === 'function' ? provider : () => '';
        },
        isOffline: () => offlineActive,
        clearCache() {
            cache.clear();
        },
        hasCached(text) {
            const key = String(text || '').trim();
            return !!key && !!cache.get(key)?.result;
        },
        // Bản dịch đã có (thường do prefetch) để hiện ngay cùng câu gốc, không chờ request.
        getCached(text) {
            const key = String(text || '').trim();
            return (key && cache.get(key)?.result) || '';
        },
        translateCaption(text, settings) {
            const key = String(text || '').trim();
            if (!key) {
                return Promise.resolve({ text: '', error: '' });
            }
            setTargetLanguage(settings?.targetLang);
            const cached = cache.get(key);
            if (cached?.result) {
                return Promise.resolve({ text: cached.result, error: '' });
            }
            const sourceLanguage = resolveSourceLanguage(key, settings?.targetLang);
            // Phụ đề đã bằng ngôn ngữ đích (video lồng tiếng Việt, đích tiếng Việt): không dịch, nhớ là "giống gốc"
            // để khung phụ đề chỉ hiện một dòng và prefetch không xếp lại câu này.
            if (sourceLanguage && sourceLanguage === baseLang(settings?.targetLang)) {
                cache.set(key, { result: key });
                return Promise.resolve({ text: key, error: '' });
            }
            let promise = pending.get(key);
            if (!promise) {
                const requestCache = cache;
                const requestPending = pending;
                promise = (async () => {
                    try {
                        const result = await translateDetailed(key, {
                            cache: requestCache,
                            targetLanguage: settings?.targetLang,
                            sourceLanguage
                        });
                        const translated = String(result?.translatedText || '').trim();
                        if (translated) {
                            if (requestCache === cache) offlineActive = result?.provider === 'bergamot-offline';
                            return { text: translated, error: '' };
                        }
                        return { text: '', error: result?.error || 'Lỗi dịch tạm thời, thử lại sau.' };
                    } catch (error) {
                        return { text: '', error: String(error?.message || 'Lỗi dịch tạm thời, thử lại sau.') };
                    } finally {
                        requestPending.delete(key);
                    }
                })();
                requestPending.set(key, promise);
            }
            return promise;
        }
    };
})();
