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
    const isTopFrameSender = (sender) => typeof sender?.frameId !== 'number' || sender.frameId === 0;

    const handleOpenTab = async (payload, sender) => {
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can open tabs' };
        }
        const url = payload?.url;
        if (!url) {
            return { ok: false, error: 'Missing url' };
        }
        if (!isWebUrl(url)) {
            return { ok: false, error: 'Unsupported url' };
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

    const handleTranslateText = async (payload) => {
        const text = String(payload?.text ?? '').trim();
        if (!text) {
            return { ok: false, error: 'Missing text for translation' };
        }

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
                budgetMs: payload?.offlineBudgetMs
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
                          budgetMs: payload?.offlineBudgetMs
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

    const handleDownloadDataUrl = async (payload, sender) => {
        if (!isTopFrameSender(sender)) {
            return { ok: false, error: 'Only the top frame can download files' };
        }
        const url = String(payload?.url ?? '').trim();
        const filename = String(payload?.filename ?? '').trim();
        if (!url) {
            return { ok: false, error: 'Missing url for download' };
        }
        // Content script chỉ tải dữ liệu nó tự tạo (ảnh chụp, ảnh đã lấy về) dưới dạng data URL.
        // Chỉ nhận ảnh không phải SVG: `data:text/html`, `data:image/svg+xml` hay `data:application/*` có thể chứa mã chạy được.
        if (!/^data:image\//i.test(url) || /^data:image\/svg\+xml\b/i.test(url)) {
            return { ok: false, error: 'Unsupported download url' };
        }

        const downloadId = await chrome.downloads.download({
            url,
            filename: filename || undefined,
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

    const handleFetchImageDataUrl = async (payload, sender) => {
        const url = String(payload?.url ?? '').trim();
        if (!url) {
            return { ok: false, error: 'Missing image url' };
        }
        const target = parseUrl(url);
        if (!target || !['http:', 'https:', 'data:'].includes(target.protocol)) {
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
                // redirect in a service worker comes back opaque with the Location hidden,
                // so the loop above can never follow it. Retry only this fixed endpoint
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
        if (typeof sender.frameId === 'number' && sender.frameId !== 0) {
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
    // frame each key belongs to is learned from its own sends, and an unknown key is broadcast to the
    // tab (every frame drops what is not addressed to it), so a restarted worker keeps working.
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
            if (existingFrameId !== undefined) {
                tabMap.delete(from);
            } else if (!evictOldestForFrame(tabMap, sender.frameId) && tabMap.size >= FVP_MAX_KEYS_PER_TAB) {
                tabMap.delete(tabMap.keys().next().value);
            }
            tabMap.set(from, sender.frameId);
        }
        const frameId = tabMap.get(to);
        const message = { type: 'gesture-ext/fvp-relay-deliver', to, from, data };
        const delivery =
            typeof frameId === 'number' ? chrome.tabs.sendMessage(tabId, message, { frameId }) : chrome.tabs.sendMessage(tabId, message);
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
