/**
 * Offscreen bridge cho Edge Neural TTS.
 *
 * WebSocket tạo từ service worker bị Chromium bỏ qua rule User-Agent
 * (crbug.com/1285664) nên bị Edge TTS trả 403. Offscreen document là document
 * context nên rule declarativeNetRequest áp dụng bình thường → giữ được giọng
 * neural. Service worker gửi 'gesture-offscreen/tts', file này gọi instance
 * EdgeTts dùng chung rồi trả audio base64 về.
 */
(() => {
    const ext = globalThis.GestureExtension;

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message?.type !== 'gesture-offscreen/tts') {
            return undefined;
        }

        const tts = ext?.background?.edgeTts;
        if (!tts?.synthesize) {
            sendResponse({ ok: false, error: 'edge-tts module unavailable in offscreen' });
            return false;
        }

        const text = String(message.payload?.text || '').trim();
        if (!text) {
            sendResponse({ ok: false, error: 'empty text' });
            return false;
        }

        tts.synthesize(text, message.payload?.options)
            .then((result) => sendResponse({ ok: true, result }))
            .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
        return true; // phản hồi bất đồng bộ
    });
})();
