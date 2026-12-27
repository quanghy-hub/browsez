(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});

    videoScreenshot.createCaptureRegion = (ctx) => {
        const { CONFIG, buildFilename, fallbackDownload } = videoScreenshot;

        let regionModeActive = false;
        let regionDragging = false;
        let activePointerId = null;
        let regionStart = null;
        let regionOverlay = null;
        let regionShade = null;
        let regionBox = null;
        let regionHint = null;
        let regionCompleteHandler = null;
        let regionCancelHandler = null;
        // Token thế hệ: tăng mỗi khi huỷ/tắt giữa chừng; downloadRegion đối chiếu sau mỗi await.
        let regionGeneration = 0;
        let keyboardRegion = null;

        const canUseRegionScreenshot = () => window.top === window;

        const PAINT_WAIT_TIMEOUT_MS = 120;
        const waitForNextPaint = () =>
            new Promise((resolve) => {
                let settled = false;
                let timer = 0;
                let raf1 = 0;
                let raf2 = 0;
                const done = () => {
                    if (settled) return;
                    settled = true;
                    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
                    if (typeof cancelAnimationFrame === 'function') {
                        if (raf1) cancelAnimationFrame(raf1);
                        if (raf2) cancelAnimationFrame(raf2);
                    }
                    resolve();
                };
                if (typeof setTimeout === 'function') {
                    timer = setTimeout(done, PAINT_WAIT_TIMEOUT_MS);
                }
                if (typeof requestAnimationFrame === 'function') {
                    raf1 = requestAnimationFrame(() => {
                        raf1 = 0;
                        raf2 = requestAnimationFrame(() => {
                            raf2 = 0;
                            done();
                        });
                    });
                } else {
                    done();
                }
            });

        // Mọi floating root của extension (không chỉ trigger chụp của module này): hiện trong lúc
        // chụp sẽ dính vào ảnh. Selector lấy từ extension-ui-guard và các module floating khác;
        // cố ý KHÔNG ẩn #fvp-wrapper vì nó bọc chính <video> cần chụp.
        const FLOATING_UI_SELECTOR = [
            '.gesture-floating-action-button',
            '.gesture-video-screenshot-trigger',
            '#gesture-quick-search-ui-host',
            '.gesture-quick-search-bubble',
            '.gesture-google-search-trigger',
            '.gesture-google-search-panel',
            '#fvp-container',
            '#fvp-master-icon',
            '#fvp-menu',
            '#gesture-ext-pager',
            '#gesture-youtube-subtitles-toggle',
            '#gesture-youtube-subtitles-tts-toggle',
            '.gesture-inline-translate-box',
            '.gesture-inline-translate-selection-panel',
            '.gesture-screen-record-border',
            '.gesture-screen-record-control'
        ].join(', ');

        // visibility (không phải display) để không reflow trang trước khi chụp; ref-count qua WeakMap
        // để hai lần downloadRegion chồng nhau không ghi đè visibility gốc thành 'hidden' mãi mãi.
        const hiddenFloatingCounts = new WeakMap();
        const hideOtherFloatingUi = () => {
            const hidden = [];
            try {
                document.querySelectorAll?.(FLOATING_UI_SELECTOR)?.forEach((element) => {
                    if (!element?.style) return;
                    const entry = hiddenFloatingCounts.get(element);
                    if (entry) {
                        entry.count += 1;
                    } else {
                        hiddenFloatingCounts.set(element, { count: 1, original: element.style.visibility || '' });
                        element.style.visibility = 'hidden';
                    }
                    hidden.push(element);
                });
            } catch {
                // Fake/minimal DOM without selector support: the own-trigger suspension still applies.
            }
            return hidden;
        };

        const restoreFloatingUi = (hidden = []) => {
            hidden.forEach((element) => {
                const entry = hiddenFloatingCounts.get(element);
                if (!entry) return;
                entry.count -= 1;
                if (entry.count <= 0) {
                    hiddenFloatingCounts.delete(element);
                    if (element?.style) element.style.visibility = entry.original;
                }
            });
        };

        const createImageFromUrl = (url) =>
            new Promise((resolve, reject) => {
                const image = new Image();
                image.onload = () => resolve(image);
                image.onerror = () => reject(new Error('Cannot load captured screenshot'));
                image.src = url;
            });

        const normalizeRegion = (start, end) => {
            const left = Math.max(0, Math.min(start.x, end.x));
            const top = Math.max(0, Math.min(start.y, end.y));
            const right = Math.min(window.innerWidth, Math.max(start.x, end.x));
            const bottom = Math.min(window.innerHeight, Math.max(start.y, end.y));
            return {
                left,
                top,
                width: Math.max(0, right - left),
                height: Math.max(0, bottom - top)
            };
        };

        const updateRegionBox = (region) => {
            keyboardRegion = { ...region };
            if (!regionBox) {
                return;
            }
            regionBox.style.display = region.width && region.height ? 'block' : 'none';
            regionBox.style.left = `${region.left}px`;
            regionBox.style.top = `${region.top}px`;
            regionBox.style.width = `${region.width}px`;
            regionBox.style.height = `${region.height}px`;
        };

        const removeRegionOverlay = () => {
            regionGeneration += 1;
            keyboardRegion = null;
            regionOverlay?.remove();
            regionOverlay = null;
            regionShade = null;
            regionBox = null;
            regionHint = null;
            regionModeActive = false;
            regionDragging = false;
            activePointerId = null;
            regionStart = null;
            regionCompleteHandler = null;
            regionCancelHandler = null;
        };

        // Thoát chế độ chọn vùng mà không hoàn tất (Esc, pointercancel, tắt tính năng): báo cho người gọi
        // để giải phóng tài nguyên đã xin trước (vd. luồng ghi màn hình).
        const cancelRegionMode = () => {
            const onCancel = regionModeActive ? regionCancelHandler : null;
            removeRegionOverlay();
            onCancel?.();
        };

        const downloadRegion = async (region) => {
            if (region.width < CONFIG.minRegionSize || region.height < CONFIG.minRegionSize) {
                return;
            }
            const generation = regionGeneration;
            const isStale = () => generation !== regionGeneration || (ctx.isFeatureEnabled && !ctx.isFeatureEnabled());

            // Ẩn UI nổi của extension trước khi chụp để không bị in vào ảnh.
            // suspend nằm trong try để lỗi ở đây vẫn khôi phục các phần tử đã ẩn ở finally.
            const hiddenFloatingUi = hideOtherFloatingUi();
            try {
                ctx.suspendFloatingOverlays?.();
                if (isStale() || !window.innerWidth || !window.innerHeight) return;
                await waitForNextPaint();
                if (isStale()) return;
                const response = await ext.shared.tabActions.captureVisibleTab();
                if (isStale()) return;
                if (!response?.ok || !response.url) {
                    throw new Error(response?.error || 'Capture visible tab failed');
                }

                const image = await createImageFromUrl(response.url);
                if (isStale()) return;
                if (!window.innerWidth || !window.innerHeight || !image.naturalWidth || !image.naturalHeight) {
                    return;
                }
                // captureVisibleTab frames the *visual* viewport: under pinch-zoom the
                // pointer/layout coords must be shifted by the visual offset and scaled
                // by visual (not layout) size. Falls back to layout size at scale 1.
                const visualViewport = window.visualViewport;
                const viewportWidth = visualViewport?.width || window.innerWidth;
                const viewportHeight = visualViewport?.height || window.innerHeight;
                const offsetX = visualViewport?.offsetLeft || 0;
                const offsetY = visualViewport?.offsetTop || 0;
                const scaleX = image.naturalWidth / viewportWidth;
                const scaleY = image.naturalHeight / viewportHeight;
                const sx = Math.min(image.naturalWidth - 1, Math.max(0, Math.round((region.left - offsetX) * scaleX)));
                const sy = Math.min(image.naturalHeight - 1, Math.max(0, Math.round((region.top - offsetY) * scaleY)));
                const sw = Math.min(image.naturalWidth - sx, Math.max(1, Math.round(region.width * scaleX)));
                const sh = Math.min(image.naturalHeight - sy, Math.max(1, Math.round(region.height * scaleY)));

                const canvas = document.createElement('canvas');
                canvas.width = sw;
                canvas.height = sh;
                const canvasContext = canvas.getContext('2d');
                if (!canvasContext) {
                    throw new Error('Canvas 2D context unavailable');
                }

                if (isStale()) return;
                canvasContext.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
                const url = await new Promise((resolve, reject) => {
                    if (typeof canvas.toBlob === 'function') {
                        canvas.toBlob((blob) => {
                            if (blob) resolve(URL.createObjectURL(blob));
                            else {
                                try {
                                    resolve(canvas.toDataURL('image/png'));
                                } catch (error) {
                                    reject(error);
                                }
                            }
                        }, 'image/png');
                        return;
                    }
                    resolve(canvas.toDataURL('image/png'));
                });
                const isObjectUrl = typeof url === 'string' && url.startsWith('blob:');
                const filename = buildFilename();

                if (isStale()) {
                    if (isObjectUrl) URL.revokeObjectURL(url);
                    return;
                }
                if (!isObjectUrl) {
                    try {
                        const downloadResponse = await ext.shared.tabActions.downloadDataUrl(url, filename);
                        if (downloadResponse?.ok) {
                            return;
                        }
                    } catch {
                        // Fall through to anchor download below.
                    }
                }

                try {
                    fallbackDownload(url, filename);
                } finally {
                    // Revoke even if the download threw (previously leaked on that path).
                    if (isObjectUrl) {
                        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
                    }
                }
            } finally {
                restoreFloatingUi(hiddenFloatingUi);
                ctx.restoreFloatingOverlays?.();
            }
        };

        const startRegionMode = ({ hintText, onComplete, onCancel }) => {
            if (!ctx.isFeatureEnabled() || !canUseRegionScreenshot() || regionModeActive) {
                return false;
            }

            regionModeActive = true;
            regionCompleteHandler = typeof onComplete === 'function' ? onComplete : null;
            regionCancelHandler = typeof onCancel === 'function' ? onCancel : null;
            regionOverlay = document.createElement('div');
            regionOverlay.className = 'gesture-screen-screenshot-overlay';
            regionShade = document.createElement('div');
            regionShade.className = 'gesture-screen-screenshot-shade';
            regionBox = document.createElement('div');
            regionBox.className = 'gesture-screen-screenshot-box';
            regionHint = document.createElement('div');
            regionHint.className = 'gesture-screen-screenshot-hint';
            regionHint.setAttribute?.('role', 'status');
            regionHint.setAttribute?.('aria-live', 'polite');
            regionHint.textContent = hintText || 'Kéo chuột hoặc dùng phím mũi tên để chọn vùng, Enter để chụp, Esc để huỷ';
            // Bàn phím: overlay focusable để chọn vùng không cần chuột.
            regionOverlay.tabIndex = 0;
            regionOverlay.setAttribute?.('tabindex', '0');
            regionOverlay.setAttribute?.('role', 'application');
            regionOverlay.setAttribute?.('aria-label', 'Chọn vùng chụp: phím mũi tên di chuyển, Shift+mũi tên đổi kích thước, Enter chụp, Esc huỷ');
            const kw = Math.min(320, window.innerWidth || 320);
            const kh = Math.min(200, window.innerHeight || 200);
            keyboardRegion = {
                left: Math.max(0, Math.round(((window.innerWidth || kw) - kw) / 2)),
                top: Math.max(0, Math.round(((window.innerHeight || kh) - kh) / 2)),
                width: kw,
                height: kh
            };

            regionOverlay.append(regionShade, regionBox, regionHint);
            document.documentElement.appendChild(regionOverlay);

            regionOverlay.addEventListener('pointerdown', onRegionPointerDown, true);
            regionOverlay.addEventListener('pointermove', onRegionPointerMove, true);
            regionOverlay.addEventListener('pointerup', onRegionPointerUp, true);
            regionOverlay.addEventListener('pointercancel', onRegionPointerCancel, true);
            regionOverlay.addEventListener('keydown', onRegionKeyDown, true);
            updateRegionBox(keyboardRegion);
            regionOverlay.focus?.();
            return true;
        };

        const onRegionPointerDown = (event) => {
            if (event.button !== 0 || regionDragging) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            regionDragging = true;
            activePointerId = event.pointerId ?? null;
            regionStart = { x: event.clientX, y: event.clientY };
            regionHint?.remove();
            regionHint = null;
            try {
                regionOverlay?.setPointerCapture?.(event.pointerId);
            } catch {
                // Pointer may already be released or synthetic event lacks an active pointer.
            }
            updateRegionBox({ left: event.clientX, top: event.clientY, width: 0, height: 0 });
        };

        const onRegionPointerMove = (event) => {
            if (!regionDragging || !regionStart) {
                return;
            }
            if (activePointerId !== null && event.pointerId !== undefined && event.pointerId !== activePointerId) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            updateRegionBox(normalizeRegion(regionStart, { x: event.clientX, y: event.clientY }));
        };

        const onRegionPointerUp = (event) => {
            if (!regionDragging || !regionStart || event.button !== 0) {
                return;
            }
            if (activePointerId !== null && event.pointerId !== undefined && event.pointerId !== activePointerId) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            const region = normalizeRegion(regionStart, { x: event.clientX, y: event.clientY });
            const onComplete = regionCompleteHandler;
            removeRegionOverlay();
            onComplete?.(region);
        };

        const onRegionPointerCancel = (event) => {
            if (activePointerId !== null && event.pointerId !== undefined && event.pointerId !== activePointerId) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            cancelRegionMode();
        };

        const onRegionKeyDown = (event) => {
            if (!regionModeActive) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancelRegionMode();
                return;
            }
            if (event.key === 'Enter') {
                if (!keyboardRegion || keyboardRegion.width < CONFIG.minRegionSize || keyboardRegion.height < CONFIG.minRegionSize) return;
                event.preventDefault();
                event.stopPropagation();
                const region = { ...keyboardRegion };
                const onComplete = regionCompleteHandler;
                removeRegionOverlay();
                onComplete?.(region);
                return;
            }
            if (!event.key?.startsWith('Arrow')) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = keyboardRegion || { left: 0, top: 0, width: 0, height: 0 };
            const step = event.altKey ? 1 : 10;
            const maxLeft = Math.max(0, window.innerWidth - rect.width);
            const maxTop = Math.max(0, window.innerHeight - rect.height);
            if (event.shiftKey) {
                if (event.key === 'ArrowLeft') rect.width -= step;
                if (event.key === 'ArrowRight') rect.width += step;
                if (event.key === 'ArrowUp') rect.height -= step;
                if (event.key === 'ArrowDown') rect.height += step;
                rect.width = Math.max(0, Math.min(rect.width, window.innerWidth - rect.left));
                rect.height = Math.max(0, Math.min(rect.height, window.innerHeight - rect.top));
            } else {
                if (event.key === 'ArrowLeft') rect.left -= step;
                if (event.key === 'ArrowRight') rect.left += step;
                if (event.key === 'ArrowUp') rect.top -= step;
                if (event.key === 'ArrowDown') rect.top += step;
                rect.left = Math.max(0, Math.min(rect.left, maxLeft));
                rect.top = Math.max(0, Math.min(rect.top, maxTop));
            }
            keyboardRegion = { ...rect };
            updateRegionBox(keyboardRegion);
            if (regionHint) {
                regionHint.textContent = `Vùng: ${Math.round(keyboardRegion.left)},${Math.round(keyboardRegion.top)} ${Math.round(keyboardRegion.width)}x${Math.round(keyboardRegion.height)}. Enter để chụp, Esc để huỷ`;
            }
        };

        const isRegionModeActive = () => regionModeActive;

        return {
            startRegionMode,
            downloadRegion,
            cancelRegionMode,
            canUseRegionScreenshot,
            isRegionModeActive
        };
    };
})();
