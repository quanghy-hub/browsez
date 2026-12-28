(() => {
    const ext = globalThis.GestureExtension;

    const arrayBufferToBase64 = (buffer) => {
        const bytes = new Uint8Array(buffer);
        const chunks = [];
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) {
            chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
        }
        return btoa(chunks.join(''));
    };

    // URL đến từ trang (href của link): chỉ mở http(s). Mở `data:`/`chrome:`/`file:` qua extension sẽ
    // vượt qua chặn điều hướng top-level của trình duyệt.
    const isWebUrl = (value) => /^https?:$/.test(parseUrl(value)?.protocol || '');

    // Mở/đóng tab là quyền của tab, không phải của từng frame: iframe (kể cả iframe bên thứ ba có
    // content script) không được đóng tab người dùng hay mở tab dưới danh nghĩa trang chủ. Chrome chỉ
    // gắn frameId số cho message từ content script, nên message từ extension page (không có frameId)
    // vẫn đi qua như trước.
    // Another extension messaging this one by id arrives with no tab and no frameId,
    // which would otherwise look like an extension page. Deny any sender whose id is
    // present and is not our own runtime id (when the runtime id is known; direct/
    // harness calls with no sender.id keep working).
    const hasForeignSenderId = (sender) => {
        const runtimeId = globalThis.chrome?.runtime?.id;
        return sender?.id != null && sender.id !== '' && typeof runtimeId === 'string' && runtimeId !== '' && sender.id !== runtimeId;
    };

    // Fail closed: a tab sender whose frameId is missing/non-numeric is NOT the top frame.
    // Extension pages (no tab, no frameId) and direct internal calls (no sender) still pass.
    const isTopFrameSender = (sender) => {
        if (hasForeignSenderId(sender)) return false;
        if (sender?.frameId === 0) return true;
        if (!sender?.tab && sender?.frameId === undefined) return true;
        return false;
    };

    // Valid sender for non-top-frame handlers: any numeric frameId, or an extension
    // page / direct internal call (no tab, no frameId). Malformed frameId fails closed.
    const hasValidSenderFrame = (sender) => {
        if (hasForeignSenderId(sender)) return false;
        if (sender === undefined) return true;
        if (typeof sender?.frameId === 'number') return true;
        return !sender?.tab && sender?.frameId === undefined;
    };

    // Valid sender for fetch-image-data-url (non-privileged; any frame may fetch, the
    // cookie decision is made from sender.url origin equality inside the handler).
    // Real Chrome/Firefox content-script senders ALWAYS carry a numeric frameId plus a
    // url, and page JS cannot construct a sender object at all (the browser supplies it
    // to onMessage), so a tab+url sender with frameId ABSENT is unreachable from a real
    // web-page sender — it is the shape of direct/internal callers and test harnesses.
    // A frameId that is present but malformed (string/null/object) still fails closed.
    const hasValidFetchSender = (sender) => {
        if (hasForeignSenderId(sender)) return false;
        if (sender === undefined) return true;
        if (typeof sender?.frameId === 'number') return true;
        if (sender?.frameId !== undefined) return false;
        if (!sender?.tab) return true;
        return typeof sender?.url === 'string' && sender.url.length > 0;
    };

    const handleOpenTab = async (payload, sender) => {
        // Payload validation first (grants nothing): malformed URLs are rejected for any
        // sender; the top-frame privilege check still gates the actual tab creation below.
        const url = payload?.url;
        if (!url) {
            return { ok: false, error: 'Missing url' };
        }
        if (!isWebUrl(url)) {
            return { ok: false, error: 'Unsupported url' };
        }
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can open tabs' };
        }

        const active = payload?.mode === 'fg';
        const openerTabId = sender.tab?.id;
        const index = typeof sender.tab?.index === 'number' ? sender.tab.index + 1 : undefined;

        const tab = await chrome.tabs.create({
            url,
            active,
            openerTabId,
            index
        });

        return { ok: true, tabId: tab.id };
    };

    const handleCloseCurrentTab = async (sender) => {
        if (!sender.tab?.id) {
            return { ok: false, error: 'No sender tab' };
        }
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can close the tab' };
        }

        await chrome.tabs.remove(sender.tab.id);
        return { ok: true };
    };

    // Văn bản ngắn hơn ngưỡng này thì bộ nhận diện của trình duyệt không đủ tin cậy.
    const MIN_DETECT_CHARS = 12;

    // Ưu tiên bộ nhận diện offline sẵn có của trình duyệt (CLD); không chắc chắn hoặc không có thì dùng luật thủ công.
    const detectSourceLanguage = async (text, targetLanguage) => {
        const heuristic = ext.background.translateApi?.detectSourceLanguage?.(text, targetLanguage) || '';
        if (heuristic === 'vi' || text.length < MIN_DETECT_CHARS || typeof chrome.i18n?.detectLanguage !== 'function') {
            return heuristic;
        }
        try {
            const result = await chrome.i18n.detectLanguage(text);
            const top = result?.isReliable ? result.languages?.[0]?.language : '';
            const code = String(top || '')
                .split(/[-_]/)[0]
                .toLowerCase();
            return code && code !== 'und' ? code : heuristic;
        } catch {
            return heuristic;
        }
    };

    const MAX_TRANSLATE_TEXT_CHARS = 32768;
    const MAX_TRANSLATE_META_CHARS = 64;

    const handleTranslateText = async (payload, sender) => {
        if (!hasValidSenderFrame(sender)) {
            return { ok: false, error: 'Invalid sender' };
        }
        if (payload?.text != null && typeof payload.text !== 'string') {
            return { ok: false, error: 'Missing text for translation' };
        }
        const text = String(payload?.text ?? '').trim();
        if (!text) {
            return { ok: false, error: 'Missing text for translation' };
        }
        if (text.length > MAX_TRANSLATE_TEXT_CHARS) {
            return { ok: false, error: 'Text too long for translation' };
        }
        for (const meta of [payload?.targetLanguage, payload?.sourceLanguage, payload?.provider]) {
            if (meta != null && (typeof meta !== 'string' || meta.length > MAX_TRANSLATE_META_CHARS)) {
                return { ok: false, error: 'Invalid translation request' };
            }
        }
        const offlineBudgetMs =
            typeof payload?.offlineBudgetMs === 'number' && Number.isFinite(payload.offlineBudgetMs)
                ? Math.min(Math.max(payload.offlineBudgetMs, 0), 10000)
                : undefined;

        const registry = ext.background.apiServiceRegistry;
        let targetLanguage = payload?.targetLanguage ?? registry.detectTargetLanguage(text);
        const detectedSource = payload?.sourceLanguage || (await detectSourceLanguage(text, targetLanguage));

        // Offline-first: model Bergamot en→vi chạy local (nếu đã tải +
        // bật) giúp hội thoại nhanh không phụ thuộc mạng; lỗi thì lặng lẽ rơi online.
        let provider = '';
        let translatedText = '';
        let sourceLanguage = detectedSource || 'auto';
        let fallbackReason = '';
        const offlineApi = ext.background.offlineTranslation;
        const offlineEligible =
            !!offlineApi && !!targetLanguage && offlineApi.isPairSupported(detectedSource, targetLanguage) && (await offlineApi.isEnabled());
        if (offlineEligible) {
            const offlineText = await offlineApi.tryTranslate({
                text,
                sourceLanguage: detectedSource,
                targetLanguage,
                budgetMs: offlineBudgetMs
            });
            if (offlineText) {
                provider = 'bergamot-offline';
                translatedText = offlineText;
                sourceLanguage = detectedSource;
            }
        }
        // Lý do offline thất bại (nếu có) để truy vết lượt nào đã rơi online.
        // Đọc theo cặp đã phát hiện để không gán nhầm lỗi của cặp/tab khác.
        const langPart = (value) => String(value || '').split(/[-_]/)[0].toLowerCase();
        const offlinePairKey = detectedSource && targetLanguage ? `${langPart(detectedSource)}-${langPart(targetLanguage)}` : undefined;
        const offlineFailure = !translatedText ? offlineApi?.getLastFailure?.(offlinePairKey) : null;

        if (!translatedText) {
            try {
                const result = await registry.executeTranslate({
                    text,
                    targetLanguage,
                    provider: payload?.provider || '',
                    sourceLanguage: detectedSource || undefined
                });
                provider = result.provider;
                translatedText = result.translatedText;
                sourceLanguage = result.sourceLanguage || sourceLanguage;
                fallbackReason = result.fallbackReason || (offlineFailure ? `offline: ${offlineFailure.reason}` : '');
            } catch (onlineError) {
                // Gói offline không được mất vì provider online lỗi (vd Google
                // đang cooldown 429): thử lại offline một lần — pha nạp model
                // ở lượt đầu đã làm engine ấm — trước khi trả lỗi lên trên.
                const retryText = offlineEligible
                    ? await offlineApi.tryTranslate({
                          text,
                          sourceLanguage: detectedSource,
                          targetLanguage,
                          budgetMs: offlineBudgetMs
                      })
                    : '';
                if (!retryText) {
                    throw onlineError;
                }
                provider = 'bergamot-offline';
                translatedText = retryText;
                sourceLanguage = detectedSource;
                fallbackReason = onlineError?.message || String(onlineError);
            }
        }

        // Tự chọn chiều mà kết quả vẫn giống input (vd. tên riêng): thử chiều ngược lại đúng một lần.
        // Kết quả offline trùng input thì giữ nguyên — không lật sang online chỉ vì tên riêng.
        const normalizeForCompare = (value) =>
            String(value || '')
                .toLowerCase()
                .replace(/\s+/g, ' ')
                .trim();
        if (!payload?.targetLanguage && provider !== 'bergamot-offline' && normalizeForCompare(translatedText) === normalizeForCompare(text)) {
            const flipped = targetLanguage === 'vi' ? 'en' : 'vi';
            try {
                const retry = await registry.executeTranslate({
                    text,
                    targetLanguage: flipped,
                    provider: payload?.provider || '',
                    sourceLanguage: detectedSource || undefined
                });
                const retryText = String(retry?.translatedText || '').trim();
                if (retryText && normalizeForCompare(retryText) !== normalizeForCompare(translatedText)) {
                    provider = retry.provider;
                    translatedText = retryText;
                    sourceLanguage = retry.sourceLanguage || sourceLanguage;
                    fallbackReason = retry.fallbackReason || '';
                    targetLanguage = flipped;
                }
            } catch {
                // Lỗi khi thử lại thì giữ kết quả lần đầu.
            }
        }

        return {
            ok: true,
            result: {
                provider,
                text,
                translatedText,
                sourceLanguage,
                targetLanguage,
                fallbackReason
            }
        };
    };

    const normalizeMimeType = (value) =>
        String(value || '')
            .split(';')[0]
            .trim()
            .toLowerCase();

    const isAllowedImageMime = (value) => {
        const mime = normalizeMimeType(value);
        return mime.startsWith('image/') && mime !== 'image/svg+xml';
    };

    const MAX_DATA_URL_CHARS = 4 * Math.ceil((25 * 1024 * 1024) / 3) + 64;

    const handleDownloadDataUrl = async (payload, sender) => {
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can download files' };
        }
        const url = String(payload?.url ?? '').trim();
        if (!url) {
            return { ok: false, error: 'Missing url for download' };
        }
        // Content script chỉ tải dữ liệu nó tự tạo (ảnh chụp, ảnh đã lấy về) dưới dạng data URL.
        // Strict allowlist (không chỉ prefix `data:image/`): chỉ các image mime không chạy được mã,
        // dạng base64, và payload base64 hợp lệ. SVG/html/application đều bị loại.
        const dataMatch = /^data:(image\/(?:png|jpeg|jpg|pjpeg|gif|webp|bmp|avif|tiff|heic|heif|x-icon|vnd\.microsoft\.icon));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(url);
        if (!dataMatch) {
            return { ok: false, error: 'Unsupported download url' };
        }
        // Normalize jpg/pjpeg aliases to jpeg; extension is forced from this verified mime.
        const rawMime = dataMatch[1].toLowerCase();
        const mime = rawMime === 'image/jpg' || rawMime === 'image/pjpeg' ? 'image/jpeg' : rawMime;
        const b64 = dataMatch[2];
        if (b64.replace(/=+$/, '').length % 4 === 1 || url.length > MAX_DATA_URL_CHARS) {
            return { ok: false, error: 'Unsupported download url' };
        }
        const extForMime = {
            'image/png': '.png',
            'image/jpeg': '.jpg',
            'image/gif': '.gif',
            'image/webp': '.webp',
            'image/bmp': '.bmp',
            'image/avif': '.avif',
            'image/tiff': '.tiff',
            'image/heic': '.heic',
            'image/heif': '.heif',
            'image/x-icon': '.ico',
            'image/vnd.microsoft.icon': '.ico'
        };
        // Không tin filename/extension của caller: bỏ đường dẫn, sanitize như domUtils
        // (file này chạy trong SW không nạp dom-utils nên dùng bản mirror cục bộ), rồi ép
        // extension khớp mime đã kiểm chứng ở trên.
        const sanitizeDownloadName = (value) =>
            String(value || '')
                .split(/[\\/]+/)
                .pop()
                // eslint-disable-next-line no-control-regex
                .replace(/[\u0000-\u001f\u007f]+/g, '')
                .replace(/[<>:/\\|?"]+/g, '_')
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/[. ]+$/g, '')
                .slice(0, 200)
                .replace(/[. ]+$/g, '');
        const rawName = sanitizeDownloadName(payload?.filename);
        const baseName = (rawName ? rawName.replace(/\.[^.]*$/, '') : '') || 'image';
        const safeFilename = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(baseName) ? `_${baseName}${extForMime[mime]}` : `${baseName}${extForMime[mime]}`;

        const downloadId = await chrome.downloads.download({
            url,
            filename: safeFilename,
            saveAs: false
        });
        return { ok: true, downloadId };
    };

    const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
    const MAX_IMAGE_REDIRECTS = 5;

    const parseUrl = (value) => {
        try {
            return new URL(value);
        } catch {
            return null;
        }
    };

    // Cookie chỉ gửi kèm khi ảnh cùng ORIGIN với frame gửi yêu cầu (sender.url là
    // URL của frame, không phải tab: iframe quảng cáo trên trang X không được mượn
    // cookie của X). Không so khớp theo tên miền gốc: a.github.io và b.github.io
    // là hai site khác nhau nhưng cùng "2 nhãn cuối". Tránh confused deputy.
    const isSameOriginAsSender = (target, sender) => {
        const senderUrl = parseUrl(sender?.url || '');
        if (!senderUrl || !/^https?:$/.test(senderUrl.protocol)) {
            return false;
        }
        return target.origin === senderUrl.origin;
    };

    const readImageStream = async (body, maxBytes) => {
        const reader = body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel?.().catch(() => {});
                    return { tooLarge: true, buffer: null };
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock?.();
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return { tooLarge: false, buffer: merged.buffer };
    };

    const fetchImageInFlight = new Map();
    const MAX_FETCH_IMAGE_IN_FLIGHT_PER_SENDER = 8;

    const handleFetchImageDataUrl = async (payload, sender) => {
        // Sender/commitment limits consistent with neighbours: sub-frames may fetch
        // images (malformed senders fail closed, per hasValidFetchSender), and at most
        // a few fetches per sender FRAME may be in flight at once. Bucketing per
        // tab+frameId (instead of per tab) stops one frame's favicon burst from
        // starving sibling frames in the same tab.
        if (!hasValidFetchSender(sender)) {
            return { ok: false, error: 'Invalid sender' };
        }
        const senderKey =
            typeof sender?.tab?.id === 'number'
                ? `${sender.tab.id}:${typeof sender.frameId === 'number' ? sender.frameId : 'noframe'}`
                : String(sender?.url ?? 'unknown');
        const inFlight = fetchImageInFlight.get(senderKey) || 0;
        if (inFlight >= MAX_FETCH_IMAGE_IN_FLIGHT_PER_SENDER) {
            return { ok: false, error: 'Too many image requests' };
        }
        fetchImageInFlight.set(senderKey, inFlight + 1);
        try {
            return await handleFetchImageDataUrlInner(payload, sender);
        } finally {
            const remaining = (fetchImageInFlight.get(senderKey) || 1) - 1;
            if (remaining <= 0) fetchImageInFlight.delete(senderKey);
            else fetchImageInFlight.set(senderKey, remaining);
        }
    };

    const handleFetchImageDataUrlInner = async (payload, sender) => {
        const url = String(payload?.url ?? '').trim();
        if (!url) {
            return { ok: false, error: 'Missing image url' };
        }
        if (url.length > MAX_DATA_URL_CHARS) {
            return { ok: false, error: 'Image too large' };
        }
        const target = parseUrl(url);
        if (!target || !['http:', 'https:', 'data:'].includes(target.protocol)) {
            return { ok: false, error: 'Unsupported image url' };
        }
        if ((target.protocol === 'http:' || target.protocol === 'https:') && url.length > 8192) {
            return { ok: false, error: 'Unsupported image url' };
        }

        const ocrApi = ext.background.ocrApi;
        if (target.protocol === 'data:') {
            const meta = url.slice('data:'.length).split(',')[0];
            if (!isAllowedImageMime(meta)) {
                return { ok: false, error: 'Unsupported image url' };
            }
        } else if (typeof ocrApi?.isAllowedImageUrl !== 'function' || !ocrApi.isAllowedImageUrl(url)) {
            return { ok: false, error: 'Unsupported image url' };
        }

        let currentUrl = url;
        let currentTarget = target;
        let response;
        for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
            const credentials =
                currentTarget.protocol !== 'data:' && isSameOriginAsSender(currentTarget, sender) ? 'include' : 'omit';
            const fetchOptions = { credentials, cache: 'force-cache', redirect: 'manual' };
            try {
                response = await fetch(currentUrl, fetchOptions);
            } catch {
                response = await fetch(currentUrl, { credentials: 'omit', cache: 'force-cache', redirect: 'manual' });
            }
            if (currentTarget.protocol !== 'data:' && response.status >= 300 && response.status < 400) {
                const location = response.headers?.get?.('location');
                if (!location || hop === MAX_IMAGE_REDIRECTS) {
                    return { ok: false, error: 'Image redirect blocked' };
                }
                const nextUrl = (() => {
                    try {
                        return new URL(location, currentUrl).toString();
                    } catch {
                        return '';
                    }
                })();
                const nextTarget = parseUrl(nextUrl);
                if (
                    !nextTarget ||
                    (nextTarget.protocol !== 'http:' && nextTarget.protocol !== 'https:') ||
                    (typeof ocrApi?.isAllowedImageUrl !== 'function' || !ocrApi.isAllowedImageUrl(nextUrl))
                ) {
                    return { ok: false, error: 'Unsupported image url' };
                }
                currentUrl = nextUrl;
                currentTarget = nextTarget;
                continue;
            }
            if (response.type === 'opaqueredirect') {
                // Google's s2 favicon endpoint always 301s to *.gstatic.com, but a manual
                // redirect in a service worker comes back opaque (opaqueredirect, Location
                // hidden, status 0), so the loop above can never follow or validate it.
                // The provider fetch in translate-utils.js shares this SW limitation and
                // stays fail-closed there; per-hop validation is impossible on an opaque
                // response. Retry only this fixed endpoint
                // with redirect:'follow' and pin the final host; every other endpoint
                // keeps the manual + blocked posture.
                const isGoogleFavicon =
                    hop === 0 &&
                    target.protocol === 'https:' &&
                    target.hostname === 'www.google.com' &&
                    target.pathname === '/s2/favicons';
                if (!isGoogleFavicon) {
                    return { ok: false, error: 'Image redirect blocked' };
                }
                try {
                    response = await fetch(currentUrl, { credentials: 'omit', cache: 'force-cache', redirect: 'follow' });
                } catch {
                    return { ok: false, error: 'Image redirect blocked' };
                }
                const finalTarget = parseUrl(response.url);
                if (
                    !finalTarget ||
                    finalTarget.protocol !== 'https:' ||
                    (finalTarget.hostname !== 'www.google.com' && !finalTarget.hostname.endsWith('.gstatic.com'))
                ) {
                    return { ok: false, error: 'Image redirect blocked' };
                }
                currentTarget = finalTarget;
            }
            break;
        }
        if (!response.ok) {
            return { ok: false, error: `Image request failed: ${response.status}` };
        }
        if (currentTarget.protocol !== 'data:' && response.url && (typeof ocrApi?.isAllowedImageUrl !== 'function' || !ocrApi.isAllowedImageUrl(response.url))) {
            return { ok: false, error: 'Unsupported image url' };
        }
        const declaredLength = Number(response.headers?.get?.('content-length') || 0);
        if (declaredLength > MAX_IMAGE_BYTES) {
            return { ok: false, error: 'Image too large' };
        }
        const headerMime = normalizeMimeType(response.headers?.get?.('content-type'));
        if (headerMime && !isAllowedImageMime(headerMime)) {
            return { ok: false, error: 'Response is not an image' };
        }

        if (typeof response.body?.getReader === 'function') {
            if (!isAllowedImageMime(headerMime)) {
                return { ok: false, error: 'Response is not an image' };
            }
            const { tooLarge, buffer } = await readImageStream(response.body, MAX_IMAGE_BYTES);
            if (tooLarge) {
                return { ok: false, error: 'Image too large' };
            }
            return { ok: true, dataUrl: `data:${headerMime};base64,${arrayBufferToBase64(buffer)}` };
        }

        const blob = await response.blob();
        const blobMime = normalizeMimeType(blob.type);
        if (!isAllowedImageMime(blobMime)) {
            return { ok: false, error: 'Response is not an image' };
        }
        if (blob.size > MAX_IMAGE_BYTES) {
            return { ok: false, error: 'Image too large' };
        }

        const dataUrl = `data:${blobMime};base64,${arrayBufferToBase64(await blob.arrayBuffer())}`;
        return { ok: true, dataUrl };
    };

    const handleCaptureVisibleTab = async (sender) => {
        // Chỉ frame chính được chụp cả tab: iframe (kể cả iframe bên thứ ba có content script) thì không.
        // Fail closed khi frameId thiếu/không phải số trên sender có tab (qua isTopFrameSender).
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can capture the tab' };
        }
        const windowId = sender.tab?.windowId;
        if (typeof windowId !== 'number') {
            return { ok: false, error: 'No sender window' };
        }

        const url = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
        return { ok: true, url };
    };

    const handlePerformOcr = async (payload, sender) => {
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can run OCR' };
        }
        const imageUrl = String(payload?.imageUrl ?? '').trim();
        if (!imageUrl) {
            return { ok: false, error: 'Missing imageUrl' };
        }
        // Service worker có <all_urls>: nhận URL ảnh tuỳ ý từ trang là blind SSRF vào mạng nội bộ
        // (127.0.0.1, 169.254.169.254, router LAN…). Chặn trước khi tải byte nào.
        const ocrApi = ext.background.ocrApi;
        if (typeof ocrApi?.isAllowedImageUrl !== 'function') {
            // Fail closed when the SSRF guard is unavailable; data: URLs keep prior handling.
            if (parseUrl(imageUrl)?.protocol !== 'data:') {
                return { ok: false, error: 'Unsupported image url' };
            }
        } else if (!ocrApi.isAllowedImageUrl(imageUrl)) {
            return { ok: false, error: 'Unsupported image url' };
        }

        const result = await ext.background.apiServiceRegistry.executeOcr({ imageUrl });
        return { ok: true, text: result.text, provider: result.provider };
    };

    // Floating video: relay a message between the content scripts of one tab's frames (see
    // content/video-floating/frame-channel.js). Frames are addressed by random routing keys; the
    // frame each key belongs to is learned from its own sends; an unknown key is dropped (no
    // tab-wide broadcast, which would leak the payload to unrelated third-party frames).
    const FVP_FRAME_KEY_PATTERN = /^[0-9a-f]{32}$/;
    const FVP_MAX_KEYS_PER_TAB = 64;
    const FVP_MAX_KEYS_PER_FRAME = 16;
    const FVP_MAX_TABS = 200;
    const FVP_MAX_PAYLOAD_BYTES = 16 * 1024;
    // tabId -> Map<key, frameId> so one tab cannot evict another tab's ownership entries.
    const fvpFrameIdsByTab = new Map();

    if (globalThis.chrome?.tabs?.onRemoved?.addListener) {
        globalThis.chrome.tabs.onRemoved.addListener((tabId) => {
            fvpFrameIdsByTab.delete(tabId);
        });
    }

    const evictOldestForFrame = (tabMap, frameId) => {
        let count = 0;
        let oldestKey = '';
        for (const [key, ownerFrameId] of tabMap) {
            if (ownerFrameId === frameId) {
                if (!oldestKey) oldestKey = key;
                count += 1;
            }
        }
        if (count >= FVP_MAX_KEYS_PER_FRAME && oldestKey) {
            tabMap.delete(oldestKey);
            return true;
        }
        return false;
    };

    const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

    const handleFvpRelay = (payload, sender) => {
        const tabId = sender.tab?.id;
        if (!isPlainObject(payload)) {
            return { ok: false, error: 'Invalid relay message' };
        }
        const { to, from, data } = payload;
        if (
            typeof tabId !== 'number' ||
            typeof to !== 'string' ||
            typeof from !== 'string' ||
            !FVP_FRAME_KEY_PATTERN.test(to) ||
            !FVP_FRAME_KEY_PATTERN.test(from) ||
            !isPlainObject(data)
        ) {
            return { ok: false, error: 'Invalid relay message' };
        }
        let encodedSize;
        try {
            encodedSize = JSON.stringify(data).length;
        } catch {
            return { ok: false, error: 'Invalid relay message' };
        }
        if (encodedSize > FVP_MAX_PAYLOAD_BYTES) {
            return { ok: false, error: 'Relay payload too large' };
        }
        let tabMap = fvpFrameIdsByTab.get(tabId);
        if (!tabMap) {
            if (fvpFrameIdsByTab.size >= FVP_MAX_TABS) {
                fvpFrameIdsByTab.delete(fvpFrameIdsByTab.keys().next().value);
            }
            tabMap = new Map();
            fvpFrameIdsByTab.set(tabId, tabMap);
        }
        if (typeof sender.frameId === 'number') {
            const existingFrameId = tabMap.get(from);
            if (existingFrameId !== undefined && existingFrameId !== sender.frameId) {
                return { ok: false, error: 'Frame key already owned by another frame' };
            }
            // Eviction is scoped to this frame's own keys within this tab's map only:
            // never evict another frame's entry to make room. If the tab map is full
            // and this frame has nothing of its own to evict (per-frame cap not hit),
            // the new key simply stays unregistered this round (first-come claim kept)
            // instead of evicting a victim such as the floated player's entry.
            let shouldRegister = true;
            if (existingFrameId !== undefined) {
                tabMap.delete(from);
            } else if (!evictOldestForFrame(tabMap, sender.frameId) && tabMap.size >= FVP_MAX_KEYS_PER_TAB) {
                shouldRegister = false;
            }
            if (shouldRegister) tabMap.set(from, sender.frameId);
        }
        const frameId = tabMap.get(to);
        if (typeof frameId !== 'number') {
            // Unknown routing key: drop instead of tab-wide broadcast, which would leak the
            // payload to every frame in the tab (incl. third-party iframes). The message was
            // validated and the sender's own key registered above, so this is handled-but-
            // undeliverable: report ok (callers are fire-and-forget) without sending anything.
            return { ok: true };
        }
        const message = { type: 'gesture-ext/fvp-relay-deliver', to, from, data };
        const delivery = chrome.tabs.sendMessage(tabId, message, { frameId });
        Promise.resolve(delivery).catch(() => {
            // The frame is gone or never had our content script.
        });
        return { ok: true };
    };

    const offlineApi = () => ext.background.offlineTranslation;

    const handleOfflineStatus = async () => {
        if (!offlineApi()) {
            return { ok: false, error: 'Offline module unavailable' };
        }
        const status = await offlineApi().getStatus();
        return { ok: true, status };
    };

    const handleOfflineDownload = async () => {
        if (!offlineApi()) {
            return { ok: false, error: 'Offline module unavailable' };
        }
        // Chạy nền: tiến độ cập nhật qua broadcast 'gesture-ext/offline-state'
        const outcome = offlineApi().startDownload();
        outcome.catch(() => {});
        return { ok: true, started: true };
    };

    const handleOfflineRemove = async () => {
        if (!offlineApi()) {
            return { ok: false, error: 'Offline module unavailable' };
        }
        return offlineApi().removeModel();
    };

    ext.background = ext.background || {};
    ext.background.messageHandlers = {
        handleOpenTab,
        handleCloseCurrentTab,
        handleTranslateText,
        handleDownloadDataUrl,
        handleFetchImageDataUrl,
        handleCaptureVisibleTab,
        handlePerformOcr,
        handleFvpRelay,
        handleOfflineStatus,
        handleOfflineDownload,
        handleOfflineRemove
    };
})();
