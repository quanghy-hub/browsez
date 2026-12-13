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

    const handleDownloadDataUrl = async (payload) => {
        const url = String(payload?.url ?? '').trim();
        const filename = String(payload?.filename ?? '').trim();
        if (!url) {
            return { ok: false, error: 'Missing url for download' };
        }
        // Content script chỉ tải dữ liệu nó tự tạo (ảnh chụp, ảnh đã lấy về) dưới dạng data URL.
        // Chỉ nhận ảnh: `data:text/html` hay `data:application/*` là một trang/mã chạy được tải về đĩa.
        if (!/^data:image\//i.test(url)) {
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

    const handleFetchImageDataUrl = async (payload, sender) => {
        const url = String(payload?.url ?? '').trim();
        if (!url) {
            return { ok: false, error: 'Missing image url' };
        }
        const target = parseUrl(url);
        if (!target || !['http:', 'https:', 'data:'].includes(target.protocol)) {
            return { ok: false, error: 'Unsupported image url' };
        }

        const credentials = target.protocol !== 'data:' && isSameOriginAsSender(target, sender) ? 'include' : 'omit';
        let response;
        try {
            response = await fetch(url, { credentials, cache: 'force-cache' });
        } catch {
            response = await fetch(url, { credentials: 'omit', cache: 'force-cache' });
        }
        if (!response.ok) {
            return { ok: false, error: `Image request failed: ${response.status}` };
        }
        const declaredLength = Number(response.headers?.get?.('content-length') || 0);
        if (declaredLength > MAX_IMAGE_BYTES) {
            return { ok: false, error: 'Image too large' };
        }

        const blob = await response.blob();
        if (!blob.type.startsWith('image/')) {
            return { ok: false, error: 'Response is not an image' };
        }
        if (blob.size > MAX_IMAGE_BYTES) {
            return { ok: false, error: 'Image too large' };
        }

        const dataUrl = `data:${blob.type};base64,${arrayBufferToBase64(await blob.arrayBuffer())}`;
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

    const handlePerformOcr = async (payload) => {
        const imageUrl = String(payload?.imageUrl ?? '').trim();
        if (!imageUrl) {
            return { ok: false, error: 'Missing imageUrl' };
        }
        // Service worker có <all_urls>: nhận URL ảnh tuỳ ý từ trang là blind SSRF vào mạng nội bộ
        // (127.0.0.1, 169.254.169.254, router LAN…). Chặn trước khi tải byte nào.
        const ocrApi = ext.background.ocrApi;
        if (ocrApi?.isAllowedImageUrl && !ocrApi.isAllowedImageUrl(imageUrl)) {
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
    const fvpFrameIds = new Map();

    const handleFvpRelay = (payload, sender) => {
        const tabId = sender.tab?.id;
        const { to, from, data } = payload || {};
        if (
            typeof tabId !== 'number' ||
            !FVP_FRAME_KEY_PATTERN.test(to) ||
            !FVP_FRAME_KEY_PATTERN.test(from) ||
            !data ||
            typeof data !== 'object'
        ) {
            return { ok: false, error: 'Invalid relay message' };
        }
        if (typeof sender.frameId === 'number') {
            if (fvpFrameIds.size > 500) fvpFrameIds.clear();
            fvpFrameIds.set(`${tabId}:${from}`, sender.frameId);
        }
        const frameId = fvpFrameIds.get(`${tabId}:${to}`);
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
