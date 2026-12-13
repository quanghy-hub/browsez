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
        TRANSLATE_API_TIMEOUT_MS
    };
})();
