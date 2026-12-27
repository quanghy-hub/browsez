(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});

    videoScreenshot.createInteractions = (ctx, captureVideo, captureRegion, screenRecorder) => {
        const { CONFIG } = videoScreenshot;

        const bindKeyboardShortcut = () => {
            const onKeyDown = (event) => {
                // Escape là lối thoát duy nhất được miễn guard editable/modifier/repeat.
                if (captureRegion.isRegionModeActive() && event.key === 'Escape') {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    captureRegion.cancelRegionMode();
                    return;
                }

                // F8 dừng ghi hình được miễn guard editable bên dưới: F8 không phải ký tự
                // nhập liệu, nên đang gõ trong ô nhập vẫn dừng ghi được (nút dừng cũng có).
                if (
                    screenRecorder.isRecording() &&
                    event.code === CONFIG.recordShortcutCode &&
                    !event.ctrlKey &&
                    !event.altKey &&
                    !event.metaKey
                ) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    screenRecorder.stopScreenRecording();
                    return;
                }

                // Ô nhập trong shadow DOM: event.target bị retarget thành host, phải lấy node thật.
                const target = event.composedPath?.()[0] || event.target;
                if (
                    !(target instanceof HTMLElement) ||
                    target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.tagName === 'SELECT' ||
                    target.isContentEditable ||
                    target.closest?.('[role="textbox"]') ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.metaKey
                ) {
                    return;
                }
                if (screenRecorder.isRecording() && event.code === CONFIG.recordShortcutCode) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    screenRecorder.stopScreenRecording();
                    return;
                }
                // Giữ phím không lặp lại hành động (chuyển chế độ/chụp lại liên tục).
                if (event.repeat) {
                    return;
                }
                if (event.code === CONFIG.regionShortcutCode) {
                    if (!ctx.isFeatureEnabled() || !captureRegion.canUseRegionScreenshot()) {
                        return;
                    }
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    captureRegion.startRegionMode({
                        hintText: 'Kéo chuột hoặc dùng phím mũi tên để chọn vùng, Enter để chụp, Esc để huỷ',
                        onComplete: (region) => {
                            captureRegion.downloadRegion(region).catch((error) => {
                                ext.shared.toastCore?.createToast?.(
                                    'Chụp vùng màn hình thất bại',
                                    window.innerWidth / 2,
                                    window.innerHeight / 2,
                                    2400
                                );
                                console.error('[GestureExtension] Region capture failed', error);
                            });
                        }
                    });
                    return;
                }
                if (event.code === CONFIG.recordShortcutCode) {
                    if (!ctx.isFeatureEnabled() || !screenRecorder.canUseScreenRecorder()) {
                        return;
                    }
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    screenRecorder.toggleScreenRecording();
                    return;
                }
                if (event.shiftKey || event.key?.toLowerCase() !== CONFIG.shortcutKey) {
                    return;
                }
                if (!ctx.isFeatureEnabled()) {
                    return;
                }
                if (!captureVideo.findActiveVideo()) {
                    return;
                }
                event.preventDefault();
                captureVideo.captureActiveVideo();
            };
            document.addEventListener('keydown', onKeyDown, true);
            return () => document.removeEventListener('keydown', onKeyDown, true);
        };

        return {
            bindKeyboardShortcut
        };
    };
})();
