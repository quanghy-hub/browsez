(() => {
    const ext = globalThis.GestureExtension;

    const parseGoogleTranslateResponse = (data) =>
        data?.[0]
            ?.map((item) => item?.[0] ?? '')
            .join('')
            .trim() ?? '';
    const parseMyMemoryResponse = (data) => String(data?.responseData?.translatedText || '').trim();

    const GOOGLE_TRANSLATE_CHUNK_LIMIT = 2000;
    // MyMemory (API miễn phí) chặn q > 500 BYTES phía server — chia theo byte
    // (không phải ký tự) để text tiếng Việt có dấu không bị từ chối.
    const MYMEMORY_CHUNK_LIMIT_BYTES = 450;
    const TRANSLATE_API_TIMEOUT_MS = 30000;

    const utf8ByteLength = (str) => new TextEncoder().encode(str).length;

    /**
     * Chia text thành các chunk có dung lượng UTF-8 ≤ maxBytes, ưu tiên cắt
     * tại khoảng trắng; chỉ hard-slice khi một từ dài bất thường.
     */
    const splitTranslateTextByBytes = (text, maxBytes) => {
        const normalized = normalizeTranslateText(text);
        if (!normalized) {
            return [];
        }
        if (utf8ByteLength(normalized) <= maxBytes) {
            return [normalized];
        }
        const words = normalized.split(/\s+/);
        const chunks = [];
        let current = '';
        for (const word of words) {
            const candidate = current ? `${current} ${word}` : word;
            if (utf8ByteLength(candidate) > maxBytes && current) {
                chunks.push(current);
                current = word;
            } else {
                current = candidate;
            }
            // Một từ đơn vượt giới hạn (hiếm): hard-slice theo code point
            while (utf8ByteLength(current) > maxBytes) {
                let cut = current.length - 1;
                while (cut > 0 && utf8ByteLength(current.slice(0, cut)) > maxBytes) {
                    cut -= 1;
                }
                chunks.push(current.slice(0, cut));
                current = current.slice(cut);
            }
        }
        if (current.trim()) {
            chunks.push(current);
        }
        return chunks.length ? chunks : [normalized];
    };

    // Chữ có dấu tiếng Việt (fr/es/pt cũng có é, à, â…) và chữ chỉ có trong tiếng Việt (đ, ơ, ư, ạ…)
    const VI_ACCENTED_WORD = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/iu;
    const VI_DISTINCT_WORD = /[đăơưạảặẳẵằắậẩẫầấẹẻẽệểễềếịỉĩọỏộổỗồốợởỡờớụủũựửữừứỳỵỷỹ]/iu;
    const ENGLISH_STOPWORDS = new Set(
        (
            'the and of to is in that it for with on are this you be was as at by from have not or an a ' +
            'but if do does did has had been were will would can could should may might must ' +
            'we she they my our your his her their its what which who whom when where why how ' +
            'there these those than then just into about after before over more most some any ' +
            'new now out up one two'
        ).split(' ')
    );

    // Tiếng Việt khi ≥30% từ có dấu và có ít nhất một từ mang dấu riêng của tiếng Việt
    const isMostlyVietnamese = (text) => {
        const words = String(text || '').match(/\p{L}+/gu) || [];
        if (!words.length) {
            return false;
        }
        const accentedCount = words.filter((word) => VI_ACCENTED_WORD.test(word)).length;
        return accentedCount / words.length >= 0.3 && words.some((word) => VI_DISTINCT_WORD.test(word));
    };

    const detectTargetLanguage = (text) => (isMostlyVietnamese(text) ? 'en' : 'vi');

    // Chỉ trả 'en' khi văn bản thật sự là tiếng Anh; ngôn ngữ khác để 'auto' cho provider tự nhận diện
    const detectSourceLanguage = (text, targetLanguage = '') => {
        const value = String(text || '');
        if (isMostlyVietnamese(value)) {
            return 'vi';
        }
        const letters = value.match(/\p{L}/gu) || [];
        const asciiLetters = value.match(/[A-Za-z]/g) || [];
        if (!letters.length || asciiLetters.length < letters.length * 0.9) {
            return 'auto';
        }
        const words = value.match(/\p{L}+/gu) || [];
        const looksEnglish = words.length < 5 || words.some((word) => ENGLISH_STOPWORDS.has(word.toLowerCase()));
        return looksEnglish ? 'en' : 'auto';
    };

    const normalizeTranslateText = (text) =>
        String(text || '')
            .replace(/\r\n?/g, '\n')
            .replaceAll('\u0000', '')
            .replace(/[ \t]{2,}/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();

    const splitTranslateText = (text, limit = GOOGLE_TRANSLATE_CHUNK_LIMIT) => {
        const normalized = normalizeTranslateText(text);
        if (!normalized) {
            return [];
        }
        if (normalized.length <= limit) {
            return [normalized];
        }

        const segments = normalized
            .split(/\n{2,}/)
            .map((part) => part.trim())
            .filter(Boolean);
        const chunks = [];
        let current = '';

        const pushCurrent = () => {
            const value = current.trim();
            if (value) {
                chunks.push(value);
            }
            current = '';
        };

        const splitLongSegment = (segment) => {
            const parts = segment.match(new RegExp(`.{1,${limit}}`, 'gu')) || [];
            for (const part of parts) {
                chunks.push(part.trim());
            }
        };

        for (const segment of segments) {
            if (segment.length > limit) {
                pushCurrent();
                splitLongSegment(segment);
                continue;
            }

            const candidate = current ? `${current}\n\n${segment}` : segment;
            if (candidate.length > limit) {
                pushCurrent();
                current = segment;
            } else {
                current = candidate;
            }
        }

        pushCurrent();
        return chunks.length ? chunks : [normalized];
    };

    const fetchWithTimeout = async (url, options = {}, timeoutMs, timeoutMessage) => {
        const timeout = Math.max(1, Number(timeoutMs) || 1);
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeout);
        try {
            return await fetch(url, {
                ...options,
                signal: controller.signal
            });
        } catch (error) {
            if (timedOut || error?.name === 'AbortError') {
                throw new Error(timeoutMessage, { cause: error });
            }
            throw error;
        } finally {
            clearTimeout(timer);
        }
    };

    ext.background = ext.background || {};
    ext.background.translateUtils = {
        parseGoogleTranslateResponse,
        parseMyMemoryResponse,
        detectTargetLanguage,
        detectSourceLanguage,
        isMostlyVietnamese,
        normalizeTranslateText,
        splitTranslateText,
        splitTranslateTextByBytes,
        utf8ByteLength,
        MYMEMORY_CHUNK_LIMIT_BYTES,
        fetchWithTimeout,
        GOOGLE_TRANSLATE_CHUNK_LIMIT,
        TRANSLATE_API_TIMEOUT_MS
    };
})();
