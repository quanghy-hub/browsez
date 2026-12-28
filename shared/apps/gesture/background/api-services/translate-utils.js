(() => {
    const ext = globalThis.GestureExtension;
    const { isMostlyVietnamese } = ext.shared.langDetect;

    const parseGoogleTranslateResponse = (data) =>
        data?.[0]
            ?.map((item) => item?.[0] ?? '')
            .join('')
            .trim() ?? '';
    // MyMemory trả lỗi (quota, langpair sai…) bằng responseStatus != 200 nhưng vẫn kèm
    // translatedText dạng cảnh báo trong HTTP 200 — coi đó là lỗi provider, không phải bản dịch.
    // Thiếu responseStatus (một số mock/res cũ) vẫn chấp nhận translatedText như trước.
    const parseMyMemoryResponse = (data) => {
        const status = data?.responseStatus;
        if (status !== undefined && status !== null && status !== '' && Number(status) !== 200) {
            const warning = String(data?.responseData?.translatedText || '').trim().slice(0, 120);
            throw new Error(`MyMemory provider error (responseStatus ${status})${warning ? `: ${warning}` : ''}`);
        }
        return String(data?.responseData?.translatedText || '').trim();
    };

    const GOOGLE_TRANSLATE_CHUNK_LIMIT = 2000;
    // MyMemory (API miễn phí) chặn q > 500 BYTES phía server — chia theo byte
    // (không phải ký tự) để text tiếng Việt có dấu không bị từ chối.
    const MYMEMORY_CHUNK_LIMIT_BYTES = 450;
    const TRANSLATE_API_TIMEOUT_MS = 30000;
    // Ngân sách tổng cho một lượt dịch nhiều chunk (phép thử từng chunk vẫn có timeout riêng).
    const TRANSLATE_TOTAL_TIMEOUT_MS = 60000;

    const utf8ByteLength = (str) => new TextEncoder().encode(str).length;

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

    // Tách câu giữ nguyên dấu câu kết thúc (., !, ?, …) và ngoặc/ký hiệu bọc sau dấu.
    const splitSentences = (text) =>
        (String(text || '').match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*)?/gu) || [])
            .map((part) => part.trim())
            .filter(Boolean);

    // Hard-slice theo code point: không bao giờ cắt giữa một cặp surrogate.
    const hardSliceByCodePoints = (text, limit) => {
        const max = Math.max(1, Math.floor(limit) || 1);
        const pieces = [];
        let current = '';
        for (const char of String(text || '')) {
            if (current && [...current].length >= max) {
                pieces.push(current);
                current = '';
            }
            current += char;
        }
        if (current) pieces.push(current);
        return pieces;
    };

    const hardSliceByBytes = (word, maxBytes) => {
        const max = Math.max(1, Math.floor(maxBytes) || 1);
        const pieces = [];
        let current = '';
        for (const char of String(word || '')) {
            if (current && utf8ByteLength(current) + utf8ByteLength(char) > max) {
                pieces.push(current);
                current = '';
            }
            current += char;
        }
        if (current) pieces.push(current);
        return pieces;
    };

    const separatorAfterOf = (separatorBefore) =>
        separatorBefore === 'paragraph' ? 'paragraph' : separatorBefore === 'none' ? 'none' : 'space';

    const separatorTextOf = (separatorBefore) =>
        separatorBefore === 'paragraph' ? '\n\n' : separatorBefore === 'none' ? '' : ' ';

    // Đóng gói các piece (mỗi piece ≤ limit theo measure) vào chunk, nhớ dấu ngăn cách
    // nằm giữa chunk này và chunk kế (paragraph → '\n\n', câu/từ → ' ', hard-slice → '').
    const packPieces = (pieces, limit, measure) => {
        const chunks = [];
        let current = null;
        for (const piece of pieces) {
            if (!current) {
                current = { text: piece.text, separatorAfter: 'space' };
                continue;
            }
            const separator = separatorTextOf(piece.separatorBefore);
            const candidate = `${current.text}${separator}${piece.text}`;
            // Ranh giới đoạn luôn bắt đầu chunk mới: provider có thể làm phẳng '\n\n' trong một
            // request, nhưng dấu ngăn cách ghi ở cuối chunk giúp join khôi phục đúng xuống dòng trống.
            if (piece.separatorBefore === 'paragraph' || measure(candidate) > limit) {
                current.separatorAfter = separatorAfterOf(piece.separatorBefore);
                chunks.push(current);
                current = { text: piece.text, separatorAfter: 'space' };
            } else {
                current.text = candidate;
            }
        }
        if (current) chunks.push(current);
        return chunks;
    };

    const normalizeTranslateText = (text) =>
        String(text || '')
            .replace(/\r\n?/g, '\n')
            .replaceAll('\u0000', '')
            .replace(/[ \t]{2,}/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();

    /**
     * Chia text thành các chunk có dung lượng UTF-8 ≤ maxBytes, ưu tiên cắt
     * tại khoảng trắng; chỉ hard-slice khi một từ dài bất thường.
     */
    const splitTranslateTextByBytesDetailed = (text, maxBytes) => {
        const normalized = normalizeTranslateText(text);
        if (!normalized) {
            return [];
        }
        const max = Math.max(1, Math.floor(maxBytes) || MYMEMORY_CHUNK_LIMIT_BYTES);
        if (utf8ByteLength(normalized) <= max && !/\n{2,}/.test(normalized)) {
            return [{ text: normalized, separatorAfter: 'none' }];
        }

        const pieces = [];
        for (const paragraph of normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)) {
            // Piece đầu của mỗi đoạn luôn mở đầu bằng ranh giới đoạn, kể cả khi đoạn bị tách câu.
            let paragraphPieceCount = 0;
            const addPiece = (pieceText, separatorBefore) => {
                pieces.push({ text: pieceText, separatorBefore: paragraphPieceCount ? separatorBefore : 'paragraph' });
                paragraphPieceCount += 1;
            };
            if (utf8ByteLength(paragraph) <= max) {
                addPiece(paragraph, 'paragraph');
                continue;
            }
            for (const sentence of splitSentences(paragraph)) {
                if (utf8ByteLength(sentence) <= max) {
                    addPiece(sentence, 'space');
                    continue;
                }
                // Câu dài: đóng gói theo từ theo byte, từ đơn quá dài mới hard-slice.
                let wordChunk = '';
                const flushWords = () => {
                    if (wordChunk) addPiece(wordChunk, 'space');
                    wordChunk = '';
                };
                for (const word of sentence.split(/\s+/).filter(Boolean)) {
                    if (utf8ByteLength(word) > max) {
                        flushWords();
                        hardSliceByBytes(word, max).forEach((slice, index) => {
                            addPiece(slice, index > 0 ? 'none' : 'space');
                        });
                        continue;
                    }
                    const candidate = wordChunk ? `${wordChunk} ${word}` : word;
                    if (utf8ByteLength(candidate) > max && wordChunk) {
                        flushWords();
                        wordChunk = word;
                    } else {
                        wordChunk = candidate;
                    }
                }
                flushWords();
            }
        }
        const chunks = packPieces(pieces, max, utf8ByteLength);
        return chunks.length ? chunks : [{ text: normalized, separatorAfter: 'none' }];
    };

    const splitTranslateTextByBytes = (text, maxBytes) =>
        splitTranslateTextByBytesDetailed(text, maxBytes).map((chunk) => chunk.text);

    const ENGLISH_STOPWORDS = new Set(
        (
            'the and of to is in that it for with on are this you be was as at by from have not or an a ' +
            'but if do does did has had been were will would can could should may might must ' +
            'we she they my our your his her their its what which who whom when where why how ' +
            'there these those than then just into about after before over more most some any ' +
            'new now out up one two'
        ).split(' ')
    );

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

    const isLocalOrPrivateEndpointHost = (rawHost) => {
        const host = String(rawHost || '')
            .trim()
            .toLowerCase()
            .replace(/^\[|\]$/g, '')
            .replace(/\.+$/, '');
        if (!host) return true;
        if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost') || host.endsWith('.local')) {
            return true;
        }
        // Single-label names ("router", "nas") are intranet-only, never public endpoints.
        if (!host.includes('.') && !host.includes(':')) return true;
        if (/\.(home|corp|lan|internal|intranet|private)$/.test(host)) return true;
        if (host.includes(':')) {
            const halves = host.split('::');
            if (halves.length > 2) return true;
            const parsePart = (section) => {
                if (!section) return [];
                const parts = section.split(':');
                const words = [];
                for (let i = 0; i < parts.length; i += 1) {
                    const part = parts[i];
                    if (part.includes('.')) {
                        if (i !== parts.length - 1) return null;
                        const octets = part.split('.').map(Number);
                        if (octets.length !== 4 || octets.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return null;
                        words.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
                    } else if (/^[0-9a-f]{1,4}$/.test(part)) {
                        words.push(parseInt(part, 16));
                    } else {
                        return null;
                    }
                }
                return words;
            };
            const left = parsePart(halves[0]);
            const right = halves.length === 2 ? parsePart(halves[1]) : [];
            if (!left || !right) return true;
            const words =
                halves.length === 1
                    ? left.length === 8
                        ? left
                        : null
                    : 8 - (left.length + right.length) >= 1
                      ? [...left, ...new Array(8 - (left.length + right.length)).fill(0), ...right]
                      : null;
            if (!words) return true;
            if (words.every((w) => w === 0) || (words.slice(0, 7).every((w) => w === 0) && words[7] === 1)) return true;
            if ((words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xfe00) === 0xfc00) return true;
            if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
            if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
            const isV4Mapped = words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff;
            const isNat64 = words[0] === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0);
            if (isV4Mapped || isNat64) {
                return isLocalOrPrivateEndpointHost(`${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`);
            }
            // 6to4 2002::/16 embeds an IPv4 in words[1..2]; private embeds count as private.
            if (words[0] === 0x2002) {
                return isLocalOrPrivateEndpointHost(`${words[1] >> 8}.${words[1] & 0xff}.${words[2] >> 8}.${words[2] & 0xff}`);
            }
            return words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 1;
        }
        if (!/^[0-9.]+$/.test(host)) return false;
        const octets = host.split('.').map(Number);
        if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
        const [a, b] = octets;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && (b === 0 || b === 168)) return true;
        if (a === 198 && (b === 18 || b === 19)) return true;
        return a >= 224;
    };

    // Residual SSRF limit (cannot be fully fixed from a service worker): these checks are
    // hostname-literal only. A public name whose DNS answer is a private address (or that
    // rebinds between check and connect) cannot be detected here — the SW has no DNS API
    // and fetch() cannot pin the resolved IP. The checks below still block every literal /
    // canonicalized internal target, and every redirect hop is revalidated the same way.
    const resolveProviderEndpoint = (endpoint, defaultUrl) => {
        const trimmed = String(endpoint || '').trim();
        if (!trimmed) return defaultUrl;
        let parsed;
        try {
            parsed = new URL(trimmed);
        } catch {
            throw new Error('Invalid custom provider endpoint: only public https URLs are allowed');
        }
        if (parsed.protocol !== 'https:' || isLocalOrPrivateEndpointHost(parsed.hostname)) {
            throw new Error('Invalid custom provider endpoint: only public https URLs are allowed');
        }
        return trimmed;
    };

    const splitTranslateTextDetailed = (text, limit = GOOGLE_TRANSLATE_CHUNK_LIMIT) => {
        const normalized = normalizeTranslateText(text);
        if (!normalized) {
            return [];
        }
        const max = Math.max(1, Math.floor(limit) || GOOGLE_TRANSLATE_CHUNK_LIMIT);
        if (normalized.length <= max) {
            return [{ text: normalized, separatorAfter: 'none' }];
        }

        // Đoạn ngăn bằng dòng trống trước; đoạn dài mới tách theo câu; từ đơn quá dài
        // mới hard-slice. Single newline trong đoạn vừa giới hạn giữ nguyên trong chunk.
        const pieces = [];
        for (const paragraph of normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)) {
            // Piece đầu của mỗi đoạn luôn mở đầu bằng ranh giới đoạn, kể cả khi đoạn bị tách câu.
            let paragraphPieceCount = 0;
            const addPiece = (pieceText, separatorBefore) => {
                pieces.push({ text: pieceText, separatorBefore: paragraphPieceCount ? separatorBefore : 'paragraph' });
                paragraphPieceCount += 1;
            };
            if (paragraph.length <= max) {
                addPiece(paragraph, 'paragraph');
                continue;
            }
            for (const sentence of splitSentences(paragraph)) {
                if (sentence.length <= max) {
                    addPiece(sentence, 'space');
                    continue;
                }
                for (const word of sentence.split(/\s+/).filter(Boolean)) {
                    if (word.length <= max) {
                        addPiece(word, 'space');
                        continue;
                    }
                    hardSliceByCodePoints(word, max).forEach((slice, index) => {
                        addPiece(slice, index > 0 ? 'none' : 'space');
                    });
                }
            }
        }
        const chunks = packPieces(pieces, max, (value) => value.length);
        return chunks.length ? chunks : [{ text: normalized, separatorAfter: 'none' }];
    };

    const splitTranslateText = (text, limit = GOOGLE_TRANSLATE_CHUNK_LIMIT) =>
        splitTranslateTextDetailed(text, limit).map((chunk) => chunk.text);

    // Nối các phần đã dịch bằng đúng dấu phân đoạn gốc: đoạn → '\n\n', câu/từ → ' ', hard-slice → ''.
    const joinTranslatedChunks = (translatedParts, detailedChunks) => {
        let result = '';
        translatedParts.forEach((part, index) => {
            const value = String(part || '').trim();
            if (index > 0) {
                const separatorAfter = detailedChunks?.[index - 1]?.separatorAfter;
                result += separatorAfter === 'paragraph' ? '\n\n' : separatorAfter === 'none' ? '' : ' ';
            }
            result += value;
        });
        return result.trim();
    };

    const fetchWithTimeout = async (url, options = {}, timeoutMs, timeoutMessage) => {
        const timeout = Math.max(1, Number(timeoutMs) || 1);
        const controller = new AbortController();
        const callerSignal = options?.signal;
        let timedOut = false;
        // Gộp signal của caller với timeout controller: caller huỷ thì request huỷ theo,
        // không bị signal mới ghi đè mất tín hiệu huỷ.
        const onCallerAbort = () => controller.abort(callerSignal.reason);
        if (callerSignal?.aborted) {
            controller.abort(callerSignal.reason);
        } else if (typeof callerSignal?.addEventListener === 'function') {
            callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }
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
            if (timedOut) {
                throw new Error(timeoutMessage, { cause: error });
            }
            if (error?.name === 'AbortError') {
                // Huỷ từ caller (vd đóng khung dịch): giữ nguyên AbortError để caller phân biệt timeout.
                throw error instanceof Error ? error : createAbortError(callerSignal);
            }
            throw error;
        } finally {
            clearTimeout(timer);
            if (typeof callerSignal?.removeEventListener === 'function') {
                callerSignal.removeEventListener('abort', onCallerAbort);
            }
        }
    };

    const MAX_PROVIDER_REDIRECTS = 3;

    const assertPublicHttpsUrl = (value) => {
        let parsed;
        try {
            parsed = new URL(String(value));
        } catch {
            throw new Error('Provider redirect blocked: invalid endpoint');
        }
        if (parsed.protocol !== 'https:' || isLocalOrPrivateEndpointHost(parsed.hostname)) {
            throw new Error('Provider redirect blocked: non-public endpoint');
        }
        return parsed;
    };

    const stripAuthorizationHeader = (headers) => {
        if (!headers) return headers;
        if (typeof Headers === 'function' && headers instanceof Headers) {
            const copy = new Headers(headers);
            copy.delete('authorization');
            return copy;
        }
        if (Array.isArray(headers)) return headers.filter(([k]) => String(k).toLowerCase() !== 'authorization');
        if (typeof headers === 'object') {
            const copy = {};
            for (const [k, v] of Object.entries(headers)) {
                if (String(k).toLowerCase() !== 'authorization') copy[k] = v;
            }
            return copy;
        }
        return headers;
    };

    // Provider fetch with manual redirect handling: 'follow' would happily re-issue the
    // request (incl. the DeepL Authorization header and POST body) to a redirected
    // internal host. Each hop is revalidated as a public https URL; only 307/308 keep a
    // non-GET method/body, and Authorization is stripped on cross-origin hops.
    // Residual (mitigated, not fixed): in a Chromium service worker redirect:'manual'
    // returns an opaqueredirect response (type 'opaqueredirect', status 0, no readable
    // Location/url), so per-hop validation is impossible there and a legitimate
    // provider redirect cannot be validated+followed. Falling back to 'follow' would
    // re-issue method/body/Authorization mid-chain to an origin we never validated
    // (credentials cannot be stripped reliably mid-chain), so we stay fail-closed but
    // with a distinguishable error instead of claiming validation happened.
    const fetchWithRedirectValidation = async (url, options = {}, timeoutMs, timeoutMessage) => {
        const totalMs = Math.max(1, Number(timeoutMs) || 1);
        const deadline = Date.now() + totalMs;
        let currentUrl = String(url);
        assertPublicHttpsUrl(currentUrl);
        let currentOptions = { ...options };
        for (let hop = 0; hop <= MAX_PROVIDER_REDIRECTS; hop += 1) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw new Error(timeoutMessage, { cause: new Error('Provider fetch timed out') });
            const response = await fetchWithTimeout(currentUrl, { ...currentOptions, redirect: 'manual' }, remaining, timeoutMessage);
            const status = Number(response?.status) || 0;
            if (response?.type === 'opaqueredirect' || (status === 0 && !response?.url)) {
                throw new Error('Provider redirect (opaque in SW) blocked');
            }
            if (!(status >= 300 && status < 400)) {
                if (response?.url) assertPublicHttpsUrl(response.url);
                return response;
            }
            const location = response.headers?.get?.('location');
            if (!location || hop === MAX_PROVIDER_REDIRECTS) {
                throw new Error(`Provider redirect blocked: HTTP ${status}`);
            }
            let nextUrl;
            try {
                nextUrl = new URL(location, currentUrl);
            } catch {
                throw new Error('Provider redirect blocked: invalid location');
            }
            assertPublicHttpsUrl(nextUrl.toString());
            const method = String(currentOptions.method || 'GET').toUpperCase();
            if (status !== 307 && status !== 308 && method !== 'GET' && method !== 'HEAD') {
                throw new Error(`Provider redirect blocked: HTTP ${status} for ${method}`);
            }
            if (nextUrl.origin !== new URL(currentUrl).origin) {
                currentOptions = { ...currentOptions, headers: stripAuthorizationHeader(currentOptions.headers) };
            }
            currentUrl = nextUrl.toString();
        }
        throw new Error('Provider redirect blocked: too many redirects');
    };

    ext.background = ext.background || {};
    ext.background.translateUtils = {
        parseGoogleTranslateResponse,
        parseMyMemoryResponse,
        detectTargetLanguage,
        detectSourceLanguage,
        isMostlyVietnamese,
        splitTranslateText,
        splitTranslateTextDetailed,
        splitTranslateTextByBytes,
        splitTranslateTextByBytesDetailed,
        joinTranslatedChunks,
        throwIfAborted,
        createAbortError,
        MYMEMORY_CHUNK_LIMIT_BYTES,
        GOOGLE_TRANSLATE_CHUNK_LIMIT,
        TRANSLATE_TOTAL_TIMEOUT_MS,
        fetchWithTimeout,
        fetchWithRedirectValidation,
        resolveProviderEndpoint,
        TRANSLATE_API_TIMEOUT_MS
    };
})();
