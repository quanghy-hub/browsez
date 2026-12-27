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

        const isVideoVisible = (video, { requireReady = true } = {}) => {
            if (requireReady && video.readyState !== undefined && video.readyState < 2) {
                return false;
            }
            if (typeof window.getComputedStyle === 'function') {
                try {
                    const style = window.getComputedStyle(video);
                    if (style) {
                        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
                            return false;
                        }
                        if (style.opacity !== '' && style.opacity != null) {
                            const opacity = Number(style.opacity);
                            if (Number.isFinite(opacity) && opacity <= 0) {
                                return false;
                            }
                        }
                    }
                } catch {
                    // Minimal/detached element where getComputedStyle fails: fall back to geometry checks.
                }
            }
            return true;
        };

        // Hàm này chạy mỗi lần DOM có video đổi hoặc khi cuộn: chỉ đo layout một lần mỗi video.
        const pickLargestVisible = (videos, options = {}) => {
            let best = null;
            let bestArea = 0;
            for (const video of videos) {
                if (!video?.isConnected || !video.videoWidth || !video.videoHeight) continue;
                if (!isVideoVisible(video, options)) continue;
                const rect = video.getBoundingClientRect();
                if (rect.width < CONFIG.minVideoWidth || rect.height < CONFIG.minVideoHeight) continue;
                const right = Number.isFinite(rect.right) ? rect.right : rect.left + rect.width;
                const bottom = Number.isFinite(rect.bottom) ? rect.bottom : rect.top + rect.height;
                if (rect.top >= window.innerHeight || bottom <= 0 || rect.left >= window.innerWidth || right <= 0) continue;
                const visibleWidth = Math.min(right, window.innerWidth) - Math.max(rect.left, 0);
                const visibleHeight = Math.min(bottom, window.innerHeight) - Math.max(rect.top, 0);
                if (visibleWidth <= 0 || visibleHeight <= 0) continue;
                const area = visibleWidth * visibleHeight;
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

        const findVideo = (options) => {
            const light = pickLargestVisible(document.querySelectorAll('video'), options);
            if (light) {
                // Light DOM có video: dọn cache shadow cũ để không giữ video đã detached.
                lastDeepVideos = [];
                lastDeepLookupAt = 0;
                return light;
            }
            const now = Date.now();
            if (now - lastDeepLookupAt >= DEEP_LOOKUP_INTERVAL_MS) {
                lastDeepLookupAt = now;
                lastDeepVideos = queryAllDeep('video');
            }
            return pickLargestVisible(lastDeepVideos, options);
        };

        const findActiveVideo = () => findVideo();

        const MAX_CAPTURE_DIMENSION = 2560;

        const captureVideoFrame = async (video) => {
            if (!video?.videoWidth || !video?.videoHeight) {
                showCaptureToast('Video chưa sẵn sàng để chụp', video);
                return false;
            }
            if (video.mediaKeys) {
                showCaptureToast('Video được bảo vệ bản quyền (DRM), không thể chụp', video);
                return false;
            }
            // readyState < 2 (HAVE_CURRENT_DATA): chưa có frame → vẽ sẽ ra ảnh trắng.
            if (!video.readyState || video.readyState < 2) {
                showCaptureToast('Video chưa sẵn sàng để chụp', video);
                return false;
            }

            // Cap kích thước để video 4K/8K không tốn bộ nhớ khổng lồ khi toDataURL PNG.
            const scale = Math.min(1, MAX_CAPTURE_DIMENSION / Math.max(video.videoWidth, video.videoHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            const canvasContext = canvas.getContext('2d');
            if (!canvasContext) {
                throw new Error('Canvas 2D context unavailable');
            }
            canvasContext.drawImage(video, 0, 0, canvas.width, canvas.height);
            // EME streams without exposed mediaKeys draw as an all-black frame: sample a
            // downscaled copy and refuse to save/report success for a (near-)black frame.
            // Residual: a legitimately black/faded frame is also refused (correctly useless).
            try {
                const sampleCanvas = document.createElement('canvas');
                sampleCanvas.width = 32;
                sampleCanvas.height = 32;
                const sampleContext = sampleCanvas.getContext?.('2d');
                if (sampleContext && typeof sampleContext.getImageData === 'function') {
                    sampleContext.drawImage(canvas, 0, 0, 32, 32);
                    const data = sampleContext.getImageData(0, 0, 32, 32)?.data;
                    if (data && data.length >= 32 * 32 * 4) {
                        let maxLuminance = 0;
                        for (let i = 0; i + 2 < data.length; i += 4) {
                            const luminance = Math.max(data[i], data[i + 1], data[i + 2]);
                            if (luminance > maxLuminance) maxLuminance = luminance;
                        }
                        if (maxLuminance <= 8) {
                            showCaptureToast('Video được bảo vệ bản quyền (DRM), không thể chụp', video);
                            return false;
                        }
                    }
                }
            } catch (error) {
                // Tainted canvas (cross-origin without CORS): let the caller map SecurityError.
                if (error?.name === 'SecurityError') throw error;
            }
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

            // Chỉ coi là thành công khi fallback không báo thất bại tường minh (mặc định
            // anchor-click không trả giá trị vẫn tính là đã tải).
            try {
                if (fallbackDownload(url, filename) === false) {
                    showCaptureToast('Chụp ảnh video thất bại', video);
                    return false;
                }
            } catch {
                showCaptureToast('Chụp ảnh video thất bại', video);
                return false;
            }
            return true;
        };

        let capturing = false;

        const captureActiveVideo = () => {
            if (!ctx.isFeatureEnabled() || capturing) {
                return;
            }
            const activeVideo = findActiveVideo();
            if (!activeVideo) {
                const pendingVideo = findVideo({ requireReady: false });
                if (pendingVideo) {
                    showCaptureToast('Video chưa sẵn sàng để chụp', pendingVideo);
                } else {
                    showCaptureToast('Không tìm thấy video phù hợp để chụp', null);
                }
                return;
            }
            capturing = true;
            captureVideoFrame(activeVideo)
                .then((saved) => {
                    if (saved) {
                        showCaptureToast('Đã lưu ảnh chụp video', activeVideo);
                    }
                })
                .catch((error) => {
                    // Canvas bị "taint" khi video cross-origin thiếu CORS header.
                    if (error?.name === 'SecurityError') {
                        showCaptureToast('Video bị bảo vệ (cross-origin), không thể chụp', activeVideo);
                    } else {
                        showCaptureToast('Chụp ảnh video thất bại', activeVideo);
                    }
                    console.error('[GestureExtension] Capture failed', error);
                })
                .finally(() => {
                    capturing = false;
                });
        };

        return {
            findActiveVideo,
            captureActiveVideo
        };
    };
})();
