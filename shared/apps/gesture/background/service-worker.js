/* global GestureExtension, importScripts */
// Chỉ nạp trực tiếp 2 file tối thiểu; danh sách còn lại nằm tập trung trong
// background/imports.js (single source of truth, được build.js kiểm tra).
importScripts('/shared/namespace.js', '/background/imports.js');
importScripts(...GestureExtension.background.SW_IMPORT_PATHS);

const { STORAGE_KEY } = GestureExtension.shared.config;

const getStoredConfig = () => GestureExtension.shared.storage.getConfig();

const isExtensionPageSender = (sender) => !sender?.tab && (!sender?.id || sender.id === chrome.runtime?.id);

// Nạp sẵn engine + model dịch offline khi SW thức dậy (nếu đã bật + có
// model): lượt dịch đầu tiên của người dùng khi đó đã ấm, không phải trả
// chi phí nạp lạnh. Best-effort — lỗi được ghi vào lastFailure của module.
const prewarmOffline = GestureExtension.background.offlineTranslation?.prewarm;
if (typeof prewarmOffline === 'function') {
    prewarmOffline().catch(() => {});
}

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) {
        return;
    }
    GestureExtension.shared.cloudflareSync
        .consumeSkipNextConfigChange()
        .then((shouldSkip) => {
            if (shouldSkip) return;
            return GestureExtension.shared.cloudflareSync.scheduleAutoSync(getStoredConfig);
        })
        .catch((error) => {
            console.error('[GestureExtension] Failed to schedule Cloudflare sync', error);
        });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
        return false;
    }

    (async () => {
        const handlers = GestureExtension.background.messageHandlers;
        switch (message.type) {
            case 'gesture-ext/open-tab':
                sendResponse(await handlers.handleOpenTab(message.payload, sender));
                break;
            case 'gesture-ext/close-current-tab':
                sendResponse(await handlers.handleCloseCurrentTab(sender));
                break;
            case 'gesture-ext/translate-text':
                sendResponse(await handlers.handleTranslateText(message.payload));
                break;
            case 'gesture-ext/download-data-url':
                sendResponse(await handlers.handleDownloadDataUrl(message.payload, sender));
                break;
            case 'gesture-ext/fetch-image-data-url':
                sendResponse(await handlers.handleFetchImageDataUrl(message.payload, sender));
                break;
            case 'gesture-ext/capture-visible-tab':
                sendResponse(await handlers.handleCaptureVisibleTab(sender));
                break;
            case 'gesture-ext/perform-ocr':
                sendResponse(await handlers.handlePerformOcr(message.payload, sender));
                break;
            case 'gesture-ext/fvp-relay':
                sendResponse(handlers.handleFvpRelay(message.payload, sender));
                break;
            case 'gesture-ext/offline-status':
                if (!isExtensionPageSender(sender)) {
                    sendResponse({ ok: false, error: 'Unauthorized sender' });
                    break;
                }
                sendResponse(await handlers.handleOfflineStatus());
                break;
            case 'gesture-ext/offline-download':
                if (!isExtensionPageSender(sender)) {
                    sendResponse({ ok: false, error: 'Unauthorized sender' });
                    break;
                }
                sendResponse(await handlers.handleOfflineDownload());
                break;
            case 'gesture-ext/offline-remove':
                if (!isExtensionPageSender(sender)) {
                    sendResponse({ ok: false, error: 'Unauthorized sender' });
                    break;
                }
                sendResponse(await handlers.handleOfflineRemove());
                break;
            case 'gesture-ext/offscreen-idle':
                // Offscreen (dịch offline) rảnh lâu → đóng để giải phóng WASM.
                if (!sender.tab && String(sender.url || '').includes('/offscreen/engine.html')) {
                    await globalThis.BrowsezOffscreen?.closeOffscreenDocument?.();
                }
                sendResponse({ ok: true });
                break;
            default:
                sendResponse({ ok: false, error: `Unsupported message type: ${message.type}` });
        }
    })().catch((error) => {
        sendResponse({ ok: false, error: error?.message || String(error) });
    });

    return true;
});
