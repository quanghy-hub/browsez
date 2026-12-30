/* global GestureExtension, importScripts */
// Chỉ nạp trực tiếp 2 file tối thiểu; danh sách còn lại nằm tập trung trong
// background/imports.js (single source of truth, được build.js kiểm tra).
importScripts('/shared/namespace.js', '/background/imports.js');
// Nạp từng file trong try/catch: một module phụ (vd offline-translation) lỗi không
// còn giết toàn bộ service worker — các listener ở dưới vẫn đăng ký và trả lỗi rõ
// ràng cho từng message cần module đã hỏng. Giới hạn còn lại: module lõi
// (namespace/config/storage/sync) hỏng vẫn làm hỏng các module phụ thuộc phía sau,
// nhưng SW vẫn sống để báo lỗi thay vì chết im lặng lúc khởi động.
for (const importPath of GestureExtension.background.SW_IMPORT_PATHS || []) {
    try {
        importScripts(importPath);
    } catch (error) {
        console.error(`[GestureExtension] Bỏ qua module lỗi khi nạp: ${importPath}`, error);
    }
}

const { STORAGE_KEY } = GestureExtension.shared.config;

const getStoredConfig = () => GestureExtension.shared.storage.getConfig();

const isExtensionPageSender = (sender) => !sender?.tab && (!sender?.id || sender.id === chrome.runtime?.id);

const isOffscreenEngineSender = (sender) => {
    let parsed;
    try {
        parsed = new URL(String(sender?.url || ''));
    } catch {
        return false;
    }
    if (parsed.protocol !== 'chrome-extension:' && parsed.protocol !== 'moz-extension:') return false;
    if (parsed.pathname !== '/offscreen/engine.html') return false;
    const runtimeId = chrome.runtime?.id;
    return !runtimeId || parsed.host === runtimeId;
};

// Nạp sẵn engine + model dịch offline khi SW thức dậy (nếu đã bật + có
// model): lượt dịch đầu tiên của người dùng khi đó đã ấm, không phải trả
// chi phí nạp lạnh. Best-effort — lỗi được ghi vào lastFailure của module.
// Trên Android bỏ prewarm: mỗi lần SW thức dậy phải đọc ~40 MB model từ
// IndexedDB + băm SHA-256 chỉ để giữ ấm WASM; thay vào đó nạp lười ở lượt
// dịch đầu tiên. Fork thiếu chrome.offscreen cũng bỏ qua để khỏi tải model
// vô ích rồi mới phát hiện không chạy được.
const prewarmOffline = GestureExtension.background.offlineTranslation?.prewarm;
const offscreenAvailable = typeof chrome.offscreen?.createDocument === 'function';
const isAndroidUserAgent = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
if (typeof prewarmOffline === 'function' && offscreenAvailable && !isAndroidUserAgent) {
    prewarmOffline().catch(() => {});
}

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) {
        return;
    }
    GestureExtension.shared.cloudflareSync
        .consumeSkipNextConfigChange(changes[STORAGE_KEY]?.newValue)
        .then((shouldSkip) => {
            if (shouldSkip) return;
            return GestureExtension.shared.cloudflareSync.scheduleAutoSync(getStoredConfig);
        })
        .catch((error) => {
            console.error('[GestureExtension] Failed to schedule Cloudflare sync', error);
        });
});

// Đăng ký lại alarm auto-sync sau cài mới/cập nhật (alarm có thể bị mất khi update
// trên một số bản Chromium) và xoá mốc prewarm để lượt wake kế tiếp được nạp engine.
chrome.runtime.onInstalled?.addListener(() => {
    try {
        chrome.storage.local.remove?.('gestureOfflinePrewarmAt');
    } catch {
        // Storage không khả dụng: mốc prewarm cũ chỉ làm chậm prewarm, không hỏng SW.
    }
    GestureExtension.shared.cloudflareSync?.scheduleAutoSync?.(getStoredConfig)?.catch(() => {});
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
                sendResponse(await handlers.handleTranslateText(message.payload, sender));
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
                // Exact-match the parsed sender URL (extension origin + exact path), not a
                // substring: 'https://evil.test/offscreen/engine.html' must not qualify.
                if (!sender.tab && isOffscreenEngineSender(sender)) {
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
