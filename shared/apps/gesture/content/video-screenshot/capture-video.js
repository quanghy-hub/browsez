(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});
    const { queryAllDeep } = ext.shared.domUtils;

    videoScreenshot.createCaptureVideo = (ctx) => {
        const { CONFIG, buildFilename, fallbackDownload } = videoScreenshot;

        const showCaptureToast = (message, video) => {
            const rect = video?.getBoundingClientRect?.();
            const x = rect && rect.width ? Math.round(rect.left + rect.width / 2) : Math.round(window.innerWidth / 2);
            const y = rect && rect.height ? Math.round(rect.top + rect.height / 2) : Math.round(window.innerHeight / 2);
            ext.shared.toastCore?.createToast?.(message, x, y, 2200);
        };

        // Hàm này chạy mỗi lần DOM có video đổi hoặc khi cuộn: chỉ đo layout một lần mỗi video.
        const pickLargestVisible = (videos) => {
            let best = null;
            let bestArea = 0;
            for (const video of videos) {
                if (!video?.isConnected || !video.videoWidth || !video.videoHeight) continue;
                const rect = video.getBoundingClientRect();
                if (rect.width < CONFIG.minVideoWidth || rect.height < CONFIG.minVideoHeight) continue;
                if (rect.top >= window.innerHeight || rect.bottom <= 0 || rect.left >= window.innerWidth || rect.right <= 0) continue;
                const area = rect.width * rect.height;
                if (area > bestArea) {
                    best = video;
                    bestArea = area;
                }
            }
            return best;
        };

        // Video trong light DOM tìm bằng một querySelectorAll; đi qua shadow root (tốn hơn nhiều) chỉ
        // là dự phòng khi light DOM không có video phù hợp, tối đa một lần mỗi DEEP_LOOKUP_INTERVAL_MS.
        const DEEP_LOOKUP_INTERVAL_MS = 2000;
        let lastDeepLookupAt = 0;
        let lastDeepVideos = [];

        const findActiveVideo = () => {
            const light = pickLargestVisible(document.querySelectorAll('video'));
            if (light) return light;
            const now = Date.now();
            if (now - lastDeepLookupAt >= DEEP_LOOKUP_INTERVAL_MS) {
                lastDeepLookupAt = now;
                lastDeepVideos = queryAllDeep('video');
            }
            return pickLargestVisible(lastDeepVideos);
        };

        const captureVideoFrame = async (video) => {
            if (!video?.videoWidth || !video?.videoHeight) {
                return false;
            }

            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const canvasContext = canvas.getContext('2d');
            if (!canvasContext) {
                throw new Error('Canvas 2D context unavailable');
            }
            canvasContext.drawImage(video, 0, 0, canvas.width, canvas.height);
            const url = canvas.toDataURL('image/png');
            const filename = buildFilename();

            try {
                const response = await ext.shared.tabActions.downloadDataUrl(url, filename);
                if (response?.ok) {
                    return true;
                }
            } catch {
                // Fall through to anchor download below.
            }

            fallbackDownload(url, filename);
            return true;
        };

        const captureActiveVideo = () => {
            if (!ctx.isFeatureEnabled()) {
                return;
            }
            const activeVideo = findActiveVideo();
            if (!activeVideo) {
                showCaptureToast('Không tìm thấy video phù hợp để chụp', null);
                return;
            }
            captureVideoFrame(activeVideo)
                .then(() => {
                    showCaptureToast('Đã lưu ảnh chụp video', activeVideo);
                })
                .catch((error) => {
                    // Canvas bị "taint" khi video cross-origin thiếu CORS header.
                    if (error?.name === 'SecurityError') {
                        showCaptureToast('Video bị bảo vệ (cross-origin), không thể chụp', activeVideo);
                    } else {
                        showCaptureToast('Chụp ảnh video thất bại', activeVideo);
                    }
                    console.error('[GestureExtension] Capture failed', error);
                });
        };

        return {
            findActiveVideo,
            captureActiveVideo
        };
    };
})();
