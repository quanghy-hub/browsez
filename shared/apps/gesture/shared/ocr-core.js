(() => {
    const ext = globalThis.GestureExtension;
    const sendRuntimeMessage = (type, payload = {}, options = {}) => ext.shared.messaging.sendRuntimeMessage(type, payload, options);

    const OCR_TIMEOUT_MS = 30000;
    // Latest-wins: only the most recent extractText call may copy/toast a result.
    // A slow earlier call resolving late must not overwrite the clipboard.
    let latestRequestId = 0;
    let activeController = null;

    ext.shared.ocrCore = {
        /**
         * Chích xuất chữ từ ảnh và chép vào clipboard
         * @param {string} imageUrl URL của ảnh
         * @param {number} x Tọa độ X để hiển thị toast
         * @param {number} y Tọa độ Y để hiển thị toast
         */
        extractText: async (imageUrl, x, y) => {
            const toast = ext.shared.toastCore;
            const requestId = ++latestRequestId;
            const isStale = () => requestId !== latestRequestId;
            try {
                activeController?.abort();
            } catch {
                // AbortController của môi trường khác
            }
            const controller =
                typeof AbortController !== 'undefined' ? new AbortController() : null;
            activeController = controller;

            toast.createToast('Đang nhận diện chữ...', x, y, 3000);

            let timer = null;
            try {
                // alwaysResolve: background trả ok:false (vd. thiếu API key) thì hiện đúng lý do đó, không rơi vào catch.
                // Race với timeout phía content: AbortSignal có thể không truyền qua
                // chrome.runtime, nên một response treo không được giữ lời gọi treo theo.
                const request = sendRuntimeMessage(
                    'gesture-ext/perform-ocr',
                    { imageUrl },
                    { alwaysResolve: true, ...(controller ? { signal: controller.signal } : {}) }
                );
                const timeout =
                    typeof setTimeout !== 'function'
                        ? null
                        : new Promise((_, reject) => {
                              timer = setTimeout(() => {
                                  try {
                                      controller?.abort();
                                  } catch {
                                      // ignore
                                  }
                                  const error = new Error('OCR timed out');
                                  error.name = 'AbortError';
                                  reject(error);
                              }, OCR_TIMEOUT_MS);
                          });
                const response = /** @type {any} */ (await (timeout ? Promise.race([request, timeout]) : request));
                if (isStale()) return;

                if (!response?.ok) {
                    toast.createToast(response?.error || 'OCR không khả dụng cho ảnh này', x, y, 3500);
                    return;
                }

                const text = typeof response.text === 'string' ? response.text.trim() : '';
                if (!text) {
                    toast.createToast('Không nhận diện được chữ', x, y, 1800);
                    return;
                }

                const copied = await ext.shared.domUtils.copyText(text);
                if (isStale()) return;
                if (copied) {
                    toast.createToast('Đã chép văn bản vào clipboard', x, y, 2000);
                } else {
                    toast.createToast('Đã nhận diện chữ nhưng không chép được vào clipboard', x, y, 3000);
                }
            } catch (error) {
                if (isStale()) return;
                console.warn('[GestureExtension] OCR failed', error);
                // Minimal failure distinction: a timeout gets a retry hint, everything else
                // keeps the existing generic message (no i18n pattern in this module).
                const message = error?.name === 'AbortError' ? 'OCR quá thời gian, thử lại sau' : 'OCR không khả dụng cho ảnh này';
                toast.createToast(message, x, y, 1800);
            } finally {
                if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
                if (activeController === controller) activeController = null;
            }
        }
    };
})();
