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

    const handleOpenTab = async (payload, sender) => {
        const url = payload?.url;
        if (!url) {
            return { ok: false, error: 'Missing url' };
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

        await chrome.tabs.remove(sender.tab.id);
        return { ok: true };
    };

    const handleTranslateText = async (payload) => {
        const text = String(payload?.text ?? '').trim();
        if (!text) {
            return { ok: false, error: 'Missing text for translation' };
        }

        const registry = ext.background.apiServiceRegistry;
        const targetLanguage = payload?.targetLanguage ?? registry.detectTargetLanguage(text);
        const detectedSource = payload?.sourceLanguage || ext.background.translateApi?.detectSourceLanguage?.(text, targetLanguage) || '';

        // Offline-first: model Bergamot en→vi chạy local (nếu đã tải +
        // bật) giúp hội thoại nhanh không phụ thuộc mạng; lỗi thì lặng lẽ rơi online.
        let provider = '';
        let translatedText = '';
        let sourceLanguage = detectedSource || 'auto';
        let fallbackReason = '';
        const offlineApi = ext.background.offlineTranslation;
        if (offlineApi && targetLanguage && offlineApi.isPairSupported(detectedSource, targetLanguage) && (await offlineApi.isEnabled())) {
            const offlineText = await offlineApi.tryTranslate({
                text,
                sourceLanguage: detectedSource,
                targetLanguage
            });
            if (offlineText) {
                provider = 'bergamot-offline';
                translatedText = offlineText;
                sourceLanguage = detectedSource;
            }
        }

        if (!translatedText) {
            const result = await registry.executeTranslate({
                text,
                targetLanguage,
                provider: payload?.provider || ''
            });
            provider = result.provider;
            translatedText = result.translatedText;
            sourceLanguage = result.sourceLanguage || sourceLanguage;
            fallbackReason = result.fallbackReason || '';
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
        const windowId = sender.tab?.windowId;
        if (typeof windowId !== 'number') {
            return { ok: false, error: 'No sender window' };
        }

        const url = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
        return { ok: true, url };
    };

    const handlePerformOcr = async (payload) => {
        const imageUrl = payload?.imageUrl;
        if (!imageUrl) {
            return { ok: false, error: 'Missing imageUrl' };
        }

        const result = await ext.background.apiServiceRegistry.executeOcr({ imageUrl });
        return { ok: true, text: result.text, provider: result.provider };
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
        handleOfflineStatus,
        handleOfflineDownload,
        handleOfflineRemove
    };
})();
