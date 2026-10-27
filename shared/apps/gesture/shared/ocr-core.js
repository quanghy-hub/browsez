(() => {
    const ext = globalThis.GestureExtension;
    const sendRuntimeMessage = (type, payload = {}, options = {}) => ext.shared.messaging.sendRuntimeMessage(type, payload, options);

    ext.shared.ocrCore = {
        /**
         * Chích xuất chữ từ ảnh và chép vào clipboard
         * @param {string} imageUrl URL của ảnh
         * @param {number} x Tọa độ X để hiển thị toast
         * @param {number} y Tọa độ Y để hiển thị toast
         */
        extractText: async (imageUrl, x, y) => {
            const toast = ext.shared.toastCore;
            toast.createToast('Đang nhận diện chữ...', x, y, 3000);

            try {
                // alwaysResolve: background trả ok:false (vd. thiếu API key) thì hiện đúng lý do đó, không rơi vào catch.
                const response = await sendRuntimeMessage('gesture-ext/perform-ocr', { imageUrl }, { alwaysResolve: true });

                if (!response?.ok) {
                    toast.createToast(response?.error || 'OCR không khả dụng cho ảnh này', x, y, 3500);
                    return;
                }

                const text = response.text.trim();
                if (!text) {
                    toast.createToast('Không nhận diện được chữ', x, y, 1800);
                    return;
                }

                const copied = await ext.shared.domUtils.copyText(text);
                if (copied) {
                    toast.createToast('Đã chép văn bản vào clipboard', x, y, 2000);
                } else {
                    toast.createToast('Đã nhận diện chữ nhưng không chép được vào clipboard', x, y, 3000);
                }
            } catch {
                toast.createToast('OCR không khả dụng cho ảnh này', x, y, 1800);
            }
        }
    };
})();
