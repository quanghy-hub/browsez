(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});
    // Trì hoãn truy cập shared/* tới lúc dùng: bundle phụ đề nạp trước bundle chính.
    const queryAllDeep = (selector) => ext.shared.domUtils.queryAllDeep(selector);
    const { EARLY_VISIBLE_CAPTION_WORDS, MIN_VISIBLE_CAPTION_WORDS, MAX_VISIBLE_CAPTION_WORDS } = youtubeSubtitles;
    const CAPTION_SELECTOR = '.caption-window, .ytp-caption-window-container, .captions-text';
    // Truy vấn sâu (đi qua shadow root) tốn vài ms trên DOM YouTube; phụ đề nằm trong light DOM nên
    // chỉ dùng nó làm dự phòng, tối đa một lần mỗi DEEP_FALLBACK_INTERVAL_MS.
    const DEEP_FALLBACK_INTERVAL_MS = 2000;
    let lastDeepFallbackAt = 0;

    const normalizeCueText = (text) =>
        String(text || '')
            .replace(/\s+/g, ' ')
            .trim();
    const normalizeCaptionWords = (text) =>
        String(text || '')
            .trim()
            .split(/\s+/)
            .filter(Boolean);

    const getSubtitleTracks = (video) => {
        if (!video?.textTracks) {
            return [];
        }
        const tracks = [];
        for (let index = 0; index < video.textTracks.length; index += 1) {
            const track = video.textTracks[index];
            if (track?.kind === 'captions' || track?.kind === 'subtitles') {
                tracks.push(track);
            }
        }
        return tracks;
    };

    // Chỉ nhận track đang 'showing'. CỐ TÌNH không đụng vào mode của track
    // ở bất kỳ đâu trong module: YouTube chỉ bơm dữ liệu ASR đều đặn khi track
    // 'showing' — can thiệp mode làm cue nhả chậm hẳn (độ trễ nguồn phát).
    const getActiveCaptionTrack = (video) => {
        const tracks = getSubtitleTracks(video);
        if (!tracks.length) {
            return null;
        }
        return tracks.find((track) => track.mode === 'showing') || null;
    };

    const findCaptionContainers = () => {
        const light = document.querySelectorAll?.(CAPTION_SELECTOR) || [];
        if (light.length) return light;
        const now = Date.now();
        if (now - lastDeepFallbackAt < DEEP_FALLBACK_INTERVAL_MS) return [];
        lastDeepFallbackAt = now;
        return queryAllDeep(CAPTION_SELECTOR);
    };

    // Chỉ giữ segment trong cùng: markup lồng (segment chứa span) khiến textContent của ancestor
    // trùng text của descendant → nhân đôi từ nếu lấy cả hai.
    const innermostSegments = (nodes) => {
        const list = Array.from(nodes || []);
        return list.filter((element) => !list.some((other) => other !== element && element.contains?.(other)));
    };

    const extractCaptionTextFromDom = () => {
        const captionContainers = findCaptionContainers();
        for (const root of [...captionContainers].reverse()) {
            const lineNodes = root.querySelectorAll?.('.caption-visual-line, .ytp-caption-segment') || [];
            if (lineNodes.length) {
                const lineText = innermostSegments(lineNodes)
                    .map((line) => {
                        const nested = innermostSegments(line.querySelectorAll?.('.ytp-caption-segment, span') || []);
                        const parts = nested.length ? nested : [line];
                        return parts
                            .map((segment) => segment.textContent.trim())
                            .filter(Boolean)
                            .join(' ');
                    })
                    .filter(Boolean)
                    .join(' ')
                    .trim();
                if (lineText) {
                    return lineText;
                }
            }

            const segmentText = innermostSegments(root.querySelectorAll?.('.ytp-caption-segment, span') || [])
                .map((segment) => segment.textContent.trim())
                .filter(Boolean)
                .join(' ')
                .trim();
            if (segmentText) {
                return segmentText;
            }

            const ownText = normalizeCueText(root.textContent);
            if (ownText) {
                return ownText;
            }
        }
        return '';
    };

    // So khớp từ bỏ hoa/thường + dấu câu: auto caption của YouTube thường bị
    // viết lại giữa chừng ("hello world" -> "Hello world.") nên so khớp nguyên
    // văn làm vỡ nhận diện rolling → cả câu bị đọc lại từ đầu (lặp phụ đề).
    const normalizeCompareWord = (word) =>
        String(word || '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]/gu, '');

    // Nhận diện caption rolling (auto caption): text mới nối tiếp text cũ.
    // Tha thức tối đa 2 từ bị sửa nhưng CHỈ ở đuôi phần chung — sai số ở giữa
    // câu nghĩa là cue/mệnh đề mới, phải reset và đọc lại từ đầu.
    const isRollingContinuation = (previousWords, currentWords, state, previousNormalized, currentNormalized) => {
        const previousCompare = previousNormalized || previousWords.map(normalizeCompareWord);
        const currentCompare = currentNormalized || currentWords.map(normalizeCompareWord);
        const previousLength = previousWords.length;
        if (!previousLength) {
            return false;
        }
        const shrunk = previousLength > currentWords.length;
        // Chỉ chấp nhận caption co lại khi đang đọc dở một câu (ASR re-time rơi
        // bớt từ đuôi). Cue mới thật sự ngắn hơn sau câu dài thì consumed đã
        // vượt độ dài text mới → không rơi vào nhánh continuation.
        if (shrunk && (!(state.consumedWordCount > 0) || state.consumedWordCount > currentWords.length)) {
            return false;
        }
        const sharedLength = Math.min(previousLength, currentWords.length);
        let tailMismatches = 0;
        let matches = 0;
        for (let index = 0; index < sharedLength; index += 1) {
            if (previousCompare[index] === currentCompare[index]) {
                matches += 1;
                continue;
            }
            if (index < sharedLength - 2 || tailMismatches >= 2) {
                return false;
            }
            tailMismatches += 1;
        }
        // Không có từ nào trùng (vd. cue trước chỉ 1-2 từ "Hi guys"): đó là cue mới, không phải nối tiếp.
        return matches > 0;
    };

    const getCarryWords = (state) => {
        if (!Array.isArray(state.carryWords)) state.carryWords = [];
        return state.carryWords;
    };

    const resetChunkState = (state) => {
        state.consumedWordCount = 0;
        state.carryWords = [];
        state.pendingSince = null;
    };

    // Khung ASR cuộn: đuôi text cũ trùng đầu text mới (ít nhất 3 từ). Trả về số từ trùng, 0 nếu không.
    // KMP một lượt trên mảng đã chuẩn hoá sẵn (không chạy regex normalizer lặp lại ở mỗi phép so).
    const findFrontDropOverlap = (previousWords, currentWords, previousNormalized, currentNormalized) => {
        const pattern = currentNormalized || currentWords.map(normalizeCompareWord);
        const text = previousNormalized || previousWords.map(normalizeCompareWord);
        const patternLength = pattern.length;
        if (!patternLength || !text.length) return 0;
        const lps = new Array(patternLength).fill(0);
        for (let index = 1, length = 0; index < patternLength;) {
            if (pattern[index] === pattern[length]) lps[index++] = length += 1;
            else if (length) length = lps[length - 1];
            else lps[index++] = 0;
        }
        let matched = 0;
        for (let index = 0; index < text.length; index += 1) {
            while (matched > 0 && text[index] !== pattern[matched]) matched = lps[matched - 1];
            if (text[index] === pattern[matched]) matched += 1;
            if (matched === patternLength) {
                if (index === text.length - 1) return patternLength;
                matched = lps[matched - 1];
            }
        }
        return matched >= 3 ? matched : 0;
    };

    // Ngưỡng hiện chunk: có dấu câu ở cuối thì hiện ngay; chunk đầu của cue mới ngắn hơn chunk nối tiếp.
    const getMinChunkWords = (state, availableWords) => {
        const lastWord = availableWords[availableWords.length - 1] || '';
        if (/[.?!;:,'"]$/.test(lastWord)) return 1;
        const fresh = !(Number(state.consumedWordCount) > 0) && !getCarryWords(state).length;
        return Math.max(5, fresh ? EARLY_VISIBLE_CAPTION_WORDS : MIN_VISIBLE_CAPTION_WORDS);
    };

    // Lấy tối đa MAX_VISIBLE_CAPTION_WORDS từ: phần mang theo trước, rồi tới từ của text hiện tại.
    const takeChunk = (currentWords, state, now) => {
        const carry = getCarryWords(state);
        const available = [...carry, ...currentWords.slice(Number(state.consumedWordCount) || 0)];
        const chunk = available.slice(0, MAX_VISIBLE_CAPTION_WORDS);
        const fromCarry = Math.min(carry.length, chunk.length);
        state.carryWords = carry.slice(fromCarry);
        state.consumedWordCount = (Number(state.consumedWordCount) || 0) + chunk.length - fromCarry;
        const remaining = state.carryWords.length + Math.max(0, currentWords.length - state.consumedWordCount);
        state.pendingSince = remaining ? now : null;
        return chunk.join(' ');
    };

    youtubeSubtitles.captionSource = {
        normalizeCueText,
        getSubtitleTracks,
        getActiveCaptionTrack,
        extractCaptionTextFromDom,
        hasDomCaptionText() {
            // Kiểm tra rẻ (chỉ xem container có chữ) thay vì trích xuất toàn bộ segment mỗi lần hỏi.
            return [...findCaptionContainers()].some(
                (root) =>
                    normalizeCueText(root.textContent) || normalizeCueText(root.querySelector?.('.ytp-caption-segment, span')?.textContent)
            );
        },
        extractCaptionText(video, track) {
            if (!track) {
                // Không gate theo số track: mobile không có track showing nào nhưng caption vẫn nằm trong DOM.
                return extractCaptionTextFromDom();
            }
            const activeCues = track.activeCues;
            if (activeCues?.length) {
                const texts = [];
                for (let index = 0; index < activeCues.length; index += 1) {
                    const text = normalizeCueText(activeCues[index]?.text);
                    if (text) texts.push(text);
                }
                const joined = texts.join(' ').trim();
                if (joined) return joined;
            }
            const currentTime = video?.currentTime ?? 0;
            const cueList = track.cues;
            const cueCount = Number(cueList?.length) || 0;
            let currentCue = null;
            if (cueCount) {
                // Cue đã sắp theo startTime: tìm nhị phân cue phải nhất có startTime <= hiện tại (O(log n),
                // không copy/quét tuyến tính hàng nghìn cue mỗi lần render).
                const cueAt = (index) => cueList[index] ?? cueList.item?.(index);
                let low = 0;
                let high = cueCount - 1;
                while (low <= high) {
                    const mid = (low + high) >> 1;
                    const cue = cueAt(mid);
                    if (!cue) break;
                    if (cue.startTime <= currentTime) {
                        currentCue = cue;
                        low = mid + 1;
                    } else {
                        high = mid - 1;
                    }
                }
                if (currentCue && currentTime > currentCue.endTime) currentCue = null;
            }
            const text = normalizeCueText(currentCue?.text);
            return text || extractCaptionTextFromDom();
        },
        bindTrackCueChange(video, onChange) {
            const removers = [];
            const attachedTracks = new Set();
            const trackRemovers = new Map();
            const detachTrack = (track) => {
                if (!track || !attachedTracks.has(track)) return;
                attachedTracks.delete(track);
                const remove = trackRemovers.get(track);
                trackRemovers.delete(track);
                if (!remove) return;
                remove();
                const index = removers.indexOf(remove);
                if (index >= 0) removers.splice(index, 1);
            };
            const attachTrack = (track) => {
                if (!track || attachedTracks.has(track) || typeof track.addEventListener !== 'function') return;
                attachedTracks.add(track);
                track.addEventListener('cuechange', onChange);
                const remove = () => track.removeEventListener?.('cuechange', onChange);
                trackRemovers.set(track, remove);
                removers.push(remove);
            };
            // Track thêm sau khi bind (addtrack) cũng cần cuechange như track có sẵn; dedupe mỗi track một lần.
            const handleAddTrack = (event) => {
                if (event?.track) attachTrack(event.track);
                getSubtitleTracks(video).forEach(attachTrack);
                onChange(event);
            };
            const handleChange = (event) => {
                getSubtitleTracks(video).forEach(attachTrack);
                onChange(event);
            };
            const handleRemoveTrack = (event) => {
                if (event?.track) {
                    detachTrack(event.track);
                } else {
                    const currentTracks = getSubtitleTracks(video);
                    [...attachedTracks].forEach((track) => {
                        if (!currentTracks.includes(track)) detachTrack(track);
                    });
                }
                onChange(event);
            };
            if (typeof video?.textTracks?.addEventListener === 'function') {
                video.textTracks.addEventListener('addtrack', handleAddTrack);
                video.textTracks.addEventListener('change', handleChange);
                video.textTracks.addEventListener('removetrack', handleRemoveTrack);
                removers.push(() => {
                    video.textTracks.removeEventListener?.('addtrack', handleAddTrack);
                    video.textTracks.removeEventListener?.('change', handleChange);
                    video.textTracks.removeEventListener?.('removetrack', handleRemoveTrack);
                });
            }
            getSubtitleTracks(video).forEach(attachTrack);
            return () => {
                attachedTracks.clear();
                trackRemovers.clear();
                removers.forEach((remove) => remove());
            };
        },
        getDisplayCaptionText(currentSource, previousSource, state, now = Date.now()) {
            const currentWords = normalizeCaptionWords(currentSource);
            const previousWords = normalizeCaptionWords(previousSource);
            if (!currentWords.length) {
                return '';
            }
            const consumed = Number(state.consumedWordCount) || 0;
            const carry = getCarryWords(state);

            const previousNormalized = previousWords.map(normalizeCompareWord);
            const currentNormalized = currentWords.map(normalizeCompareWord);
            if (!isRollingContinuation(previousWords, currentWords, state, previousNormalized, currentNormalized)) {
                const overlap = previousWords.length
                    ? findFrontDropOverlap(previousWords, currentWords, previousNormalized, currentNormalized)
                    : 0;
                if (overlap) {
                    // Khung ASR cuộn lên: các từ đầu rơi khỏi màn hình. Từ đã rơi mà chưa hiện thì giữ lại.
                    const droppedEnd = previousWords.length - overlap;
                    if (consumed < droppedEnd) carry.push(...previousWords.slice(consumed, droppedEnd));
                    state.consumedWordCount = Math.max(0, consumed - droppedEnd);
                } else if (consumed > currentWords.length) {
                    // ASR thu hồi (retraction): text rút ngắn còn ít từ hơn số từ đã tiêu thụ — các từ
                    // đuôi của text cũ đã bị rút lại, không mang sang chèn trước text đã sửa.
                    state.consumedWordCount = 0;
                } else {
                    // Cue mới: phần còn lại của cue cũ (chưa kịp hiện) đi trước cue mới, không bị bỏ.
                    carry.push(...previousWords.slice(consumed));
                    state.consumedWordCount = 0;
                }
            }

            const availableWords = [...carry, ...currentWords.slice(state.consumedWordCount)];
            if (!availableWords.length) {
                return '';
            }
            if (availableWords.length < getMinChunkWords(state, availableWords)) {
                // Chưa đủ ngưỡng: chờ thêm từ; nếu caption đứng yên quá CAPTION_FLUSH_MS thì
                // takePendingCaptionText hiện phần này.
                state.pendingSince = now;
                return '';
            }
            return takeChunk(currentWords, state, now);
        },
        // Gọi ở mỗi lần render khi text caption KHÔNG đổi: hiện phần từ còn lại (câu ngắn không dấu câu,
        // đuôi câu ASR, phần sau 18 từ) khi đủ ngưỡng, khi có dấu câu, khi bị ép, hoặc khi đã chờ quá
        // CAPTION_FLUSH_MS. Nhờ đó không từ nào bị bỏ (phụ đề native đang bị ẩn).
        takePendingCaptionText(currentSource, state, now = Date.now(), { force = false } = {}) {
            const currentWords = normalizeCaptionWords(currentSource);
            const remaining = [...getCarryWords(state), ...currentWords.slice(Number(state.consumedWordCount) || 0)];
            if (!remaining.length) {
                state.pendingSince = null;
                return '';
            }
            const flushMs = youtubeSubtitles.CAPTION_FLUSH_MS || 700;
            const ready =
                force ||
                remaining.length >= getMinChunkWords(state, remaining) ||
                (Number.isFinite(state.pendingSince) && now - state.pendingSince >= flushMs);
            if (!ready) {
                if (!Number.isFinite(state.pendingSince)) state.pendingSince = now;
                return '';
            }
            return takeChunk(currentWords, state, now);
        },
        resetChunkState,
        // Tái tạo chuỗi chunk mà đường hiển thị SẼ dùng cho một danh sách cue theo
        // thứ tự phát. Prefetch dùng hàm này để khoá dịch khớp y hệt khoá lúc render
        // (nếu không, prefetch dịch cửa sổ 18 từ còn render xin chunk 5-6 từ → trượt
        // cache, mọi công prefetch thành vô ích và phụ đề vẫn trễ).
        enumerateDisplayChunkEntries(texts) {
            // Mô phỏng các nhịp takePendingCaptionText kèm chỉ số cue nguồn để prefetch giữ đúng startTime.
            const localState = { consumedWordCount: 0 };
            const entries = [];
            let previousSource = '';
            let previousIndex = 0;
            const flushMs = youtubeSubtitles.CAPTION_FLUSH_MS || 700;
            const flushPrevious = (now) => {
                if (!previousSource) return;
                for (let guard = 0; guard < 1000; guard += 1) {
                    const tail = youtubeSubtitles.captionSource.takePendingCaptionText(previousSource, localState, now);
                    if (!tail) break;
                    entries.push({ text: tail, sourceIndex: previousIndex });
                }
            };
            const list = texts || [];
            for (let index = 0; index < list.length; index += 1) {
                const source = normalizeCueText(list[index]);
                if (!source) {
                    // Giữ previousSource: cue trống thoáng qua không xoá ngữ cảnh chunking của cue trước.
                    flushPrevious(Date.now());
                    continue;
                }
                if (source === previousSource) {
                    const before = entries.length;
                    flushPrevious(Date.now() + flushMs + 1);
                    if (entries.length === before) entries.push({ text: '', sourceIndex: index });
                    continue;
                }
                entries.push({
                    text: youtubeSubtitles.captionSource.getDisplayCaptionText(source, previousSource, localState) || '',
                    sourceIndex: index
                });
                previousSource = source;
                previousIndex = index;
            }
            flushPrevious(Date.now());
            return entries;
        },
        enumerateDisplayChunks(texts) {
            return youtubeSubtitles.captionSource.enumerateDisplayChunkEntries(texts).map((entry) => entry.text);
        }
    };
})();
