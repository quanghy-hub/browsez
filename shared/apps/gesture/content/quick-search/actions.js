(() => {
    const ext = globalThis.GestureExtension;
    const quickSearch = (ext.quickSearch = ext.quickSearch || {});

    const INLINE_DISPLAYS = new Set(['inline', 'inline-block', 'contents']);
    // Trần megapixel cho canvas chuyển đổi ảnh: ảnh gốc khổng lồ (chụp 100MP) cấp phát canvas
    // full-size dễ OOM; clipboard chỉ cần bản đã hạ xuống trần này.
    const MAX_CANVAS_PIXELS = 16_000_000;

    // URL do trang cung cấp không bao giờ được vào fetch/SW/window.open trừ khi thuộc allowlist:
    // http/https/blob và data:image — chặn javascript:, data:text/html, file:, v.v.
    const isAllowedResourceUrl = (rawUrl) => {
        const value = String(rawUrl || '').trim();
        if (!value) return false;
        if (/^data:image\//i.test(value)) return true;
        try {
            const parsed = new URL(value, window.location?.href);
            return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'blob:';
        } catch {
            return false;
        }
    };

    const isAllowedNavigationUrl = (rawUrl) => {
        const value = String(rawUrl || '').trim();
        if (!value) return false;
        try {
            const parsed = new URL(value, window.location?.href);
            return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
            return false;
        }
    };

    const isCrossOriginUrl = (rawUrl) => {
        try {
            const href = window.location?.href;
            if (!href || !rawUrl) return false;
            return new URL(rawUrl, href).origin !== new URL(href).origin;
        } catch {
            return false;
        }
    };

    const scaledCanvasSize = (width, height) => {
        const w = Math.max(1, Math.floor(Number(width) || 0));
        const h = Math.max(1, Math.floor(Number(height) || 0));
        if (w * h <= MAX_CANVAS_PIXELS) {
            return { width: w, height: h };
        }
        const scale = Math.sqrt(MAX_CANVAS_PIXELS / (w * h));
        return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)) };
    };

    // Chỉ gửi cookie kèm request same-origin; URL do trang cung cấp ở cross-origin thì không kèm credential (tránh CSRF-GET).
    const credentialsForUrl = (rawUrl) => {
        try {
            const locationRef = window.location;
            const pageOrigin =
                locationRef?.origin && locationRef.origin !== 'null'
                    ? locationRef.origin
                    : locationRef?.href
                      ? new URL(locationRef.href).origin
                      : null;
            if (!pageOrigin) return 'omit';
            return new URL(rawUrl, locationRef?.href).origin === pageOrigin ? 'include' : 'omit';
        } catch {
            return 'omit';
        }
    };

    const MAX_IMAGE_FETCH_BYTES = 25 * 1024 * 1024;
    const IMAGE_FETCH_TIMEOUT_MS = 30_000;

    // Fetch an image counting bytes as they arrive: a huge/endless body is aborted at the cap
    // instead of being buffered whole by blob() first, and a hung server cannot stall forever.
    // Engines without a readable body fall back to blob() under the same signal (size still
    // checked right after); that residual path buffers, but only where streaming is unavailable.
    const fetchImageBlobCapped = async (url, init = {}) => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timer = null;
        if (controller && typeof setTimeout === 'function') {
            timer = setTimeout(() => {
                try {
                    controller.abort();
                } catch {
                    // AbortController của môi trường khác
                }
            }, IMAGE_FETCH_TIMEOUT_MS);
        }
        try {
            const response = await fetch(url, { ...init, ...(controller ? { signal: controller.signal } : {}) });
            if (!response.ok) {
                throw new Error(`Image request failed: ${response.status}`);
            }
            const declaredLength = Number(response.headers?.get?.('content-length'));
            if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_FETCH_BYTES) {
                throw new Error('Image too large');
            }
            const reader = response.body?.getReader?.();
            if (reader && typeof Blob !== 'undefined') {
                const contentType = String(response.headers?.get?.('content-type') || '').split(';')[0].trim();
                const chunks = [];
                let total = 0;
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    total += value?.byteLength ?? value?.length ?? 0;
                    if (total > MAX_IMAGE_FETCH_BYTES) {
                        try {
                            await reader.cancel?.();
                        } catch {
                            // Reader đã đóng.
                        }
                        throw new Error('Image too large');
                    }
                    if (value) chunks.push(value);
                }
                return new Blob(chunks, contentType ? { type: contentType } : undefined);
            }
            const blob = await response.blob();
            if (blob.size > MAX_IMAGE_FETCH_BYTES) {
                throw new Error('Image too large');
            }
            return blob;
        } finally {
            if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
        }
    };

    // Khối đoạn văn chứa vùng chọn: box chèn sau thẻ inline (<a>, <b>, <span>) sẽ làm vỡ đoạn.
    const findTranslateBlock = (targetNode) => {
        const detected = ext.inlineTranslate?.textBlockDetector?.getTextBlock?.(targetNode)?.node;
        if (detected) {
            return detected;
        }
        let current = targetNode;
        while (current && current !== document.body && current !== document.documentElement) {
            if (!INLINE_DISPLAYS.has(window.getComputedStyle(current).display)) {
                return current;
            }
            current = current.parentElement;
        }
        return targetNode;
    };

    // Fallback styles cho translate box khi module Inline Translate không có mặt (tắt tính năng
    // hoặc chưa nạp dom.js): box không thể chỉ dựa vào ensureStyles() tuỳ chọn rồi trần trụi.
    const TRANSLATE_STYLE_ID = 'gesture-quick-search-translate-style';
    const FALLBACK_TRANSLATE_CSS = `
        .gesture-inline-translate-box {
            display: block; width: 100%; clear: both; margin: 8px 0 0; padding-top: 6px;
            box-sizing: border-box; cursor: pointer; position: relative;
            --gesture-ilt-fg: #00bfff; --gesture-ilt-fs: 0.95em;
        }
        .gesture-inline-translate-box:focus-visible { outline: 2px solid var(--gesture-ilt-fg); outline-offset: 2px; }
        .gesture-inline-translate-text {
            color: var(--gesture-ilt-fg); white-space: pre-wrap;
            font: italic var(--gesture-ilt-fs)/1.6 system-ui; padding: 6px 12px;
        }
        .gesture-inline-translate-close {
            position: absolute; top: 0; right: 0; border: 0; background: transparent;
            color: var(--gesture-ilt-fg); cursor: pointer; font: 16px/1 system-ui; padding: 4px 8px;
        }
    `;

    quickSearch.createActions = ({
        tabActions,
        hideAllBubbles,
        clearActiveSelection,
        suppressSelectionFor,
        getSelectionSnapshot,
        getCurrentSelectionKey,
        // Optional: lets the cache key track the effective translate provider when
        // the caller wires config through (controller currently does not).
        getConfig
    }) => {
        // Mọi translate box do module này tạo đều được đăng ký tại đây, để destroy/config-off
        // dọn được kể cả khi orphan watcher của Inline Translate không chạy.
        const translateBoxes = new Set();
        const activeTranslateControllers = new Set();
        let destroyed = false;
        const removeTranslateBox = (box) => {
            if (!box) return;
            translateBoxes.delete(box);
            box.remove?.();
        };
        const abortActiveTranslations = () => {
            for (const controller of [...activeTranslateControllers]) {
                try {
                    controller.abort();
                } catch {
                    // AbortController của môi trường khác.
                }
            }
            activeTranslateControllers.clear();
        };
        const removeAllTranslateBoxes = () => {
            abortActiveTranslations();
            for (const box of [...translateBoxes]) {
                removeTranslateBox(box);
            }
            translateBoxes.clear();
        };

        // Orphan sweep owned by this module: Inline Translate's sweep only tracks its own
        // boxes, so a quick-search box whose source node the SPA removed would otherwise
        // stay visible forever (registering with dom.trackOrphanBox below is a second net).
        let translateOrphanObserver = null;
        let translatePruneFrame = 0;
        const stopTranslateOrphanWatcher = () => {
            translateOrphanObserver?.disconnect?.();
            translateOrphanObserver = null;
            if (translatePruneFrame && typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(translatePruneFrame);
                translatePruneFrame = 0;
            }
        };
        const pruneDetachedTranslateBoxes = () => {
            for (const box of [...translateBoxes]) {
                const source = box.__gestureSourceNode;
                if (box.isConnected === false || (source && source.isConnected === false)) {
                    removeTranslateBox(box);
                }
            }
            if (!translateBoxes.size) stopTranslateOrphanWatcher();
        };
        const scheduleTranslatePrune = () => {
            if (translatePruneFrame) return;
            if (typeof window.requestAnimationFrame === 'function') {
                translatePruneFrame = window.requestAnimationFrame(() => {
                    translatePruneFrame = 0;
                    pruneDetachedTranslateBoxes();
                });
            } else {
                pruneDetachedTranslateBoxes();
            }
        };
        const startTranslateOrphanWatcher = () => {
            if (translateOrphanObserver || typeof MutationObserver === 'undefined') return;
            const target = document.body || document.documentElement;
            if (!target) return;
            translateOrphanObserver = new MutationObserver(scheduleTranslatePrune);
            translateOrphanObserver.observe(target, { childList: true, subtree: true });
        };

        // Dedup + short-lived cache for repeated translates of the same selection (the 900ms
        // suppress window alone does not stop a re-click from costing another provider call).
        const QUICK_TRANSLATE_CACHE_TTL_MS = 30 * 60 * 1000;
        const QUICK_TRANSLATE_CACHE_MAX = 100;
        const quickTranslateCache = new Map();
        const quickTranslateInFlight = new Map();
        const getCachedQuickTranslation = (key) => {
            const entry = quickTranslateCache.get(key);
            if (!entry) return null;
            if (Date.now() - entry.ts > QUICK_TRANSLATE_CACHE_TTL_MS) {
                quickTranslateCache.delete(key);
                return null;
            }
            quickTranslateCache.delete(key);
            quickTranslateCache.set(key, entry);
            return entry;
        };
        const setCachedQuickTranslation = (key, entry) => {
            quickTranslateCache.delete(key);
            quickTranslateCache.set(key, { ...entry, ts: Date.now() });
            while (quickTranslateCache.size > QUICK_TRANSLATE_CACHE_MAX) {
                quickTranslateCache.delete(quickTranslateCache.keys().next().value);
            }
        };

        let fallbackStylesInjected = false;
        const ensureTranslateStyles = () => {
            const ensureStyles = ext.inlineTranslate?.dom?.ensureStyles;
            if (typeof ensureStyles === 'function') {
                try {
                    ensureStyles();
                } catch {
                    // Rơi xuống fallback tự inject bên dưới.
                }
                if (document.getElementById?.('gesture-inline-translate-style')) {
                    return;
                }
            }
            if (fallbackStylesInjected || document.getElementById?.(TRANSLATE_STYLE_ID)) {
                fallbackStylesInjected = true;
                return;
            }
            const style = document.createElement('style');
            style.id = TRANSLATE_STYLE_ID;
            style.textContent = FALLBACK_TRANSLATE_CSS;
            (document.head || document.documentElement)?.appendChild(style);
            fallbackStylesInjected = true;
        };

        // Hàm nội bộ đặt tên riêng thay vì dựa vào `this.openSearchTab` của object literal
        // (binding mong manh khi method bị destructure).
        const openSearchTab = async (url) => {
            if (!url || !isAllowedNavigationUrl(url)) {
                return { ok: false, error: 'URL không hợp lệ' };
            }
            const selectionSnapshot = getSelectionSnapshot();
            suppressSelectionFor(selectionSnapshot?.key || getCurrentSelectionKey() || '');
            clearActiveSelection();
            hideAllBubbles();
            let result;
            try {
                result = await tabActions.openTab(url, 'fg');
            } catch {
                result = null;
            }
            if (!result?.ok) {
                const opened = window.open(url, '_blank', 'noopener');
                if (!opened) {
                    return { ok: false, error: 'Popup blocked' };
                }
                return { ok: true };
            }
            return result;
        };

        return {
            openSearchTab,
            destroy() {
                destroyed = true;
                stopTranslateOrphanWatcher();
                quickTranslateInFlight.clear();
                removeAllTranslateBoxes();
            },
            cleanupTranslateBoxes: () => {
                stopTranslateOrphanWatcher();
                removeAllTranslateBoxes();
            },
            async downloadImage(url, x, y) {
                const toast = (message, duration) => ext.shared.toastCore.createToast(message, x, y, duration);
                if (!isAllowedResourceUrl(url)) {
                    toast('URL ảnh không hợp lệ', 1500);
                    return;
                }
                const filenameBase = `image_${Date.now()}`;

                // Chuẩn: lấy dataUrl qua service worker rồi tải bằng chrome.downloads.
                // Đường này không bị CORS và tôn trọng đúng tên/đuôi file.
                try {
                    const response = await ext.shared.messaging.sendRuntimeMessage(
                        'gesture-ext/fetch-image-data-url',
                        { url },
                        { alwaysResolve: true }
                    );
                    if (!response?.ok || !response.dataUrl) {
                        throw new Error(response?.error || 'Unable to fetch image');
                    }
                    // dataUrl có dạng "data:<mime>;base64,..." — tách mime từ đó.
                    const mime = String(response.dataUrl).slice(5).split(';')[0];
                    const extension = quickSearch.resolveImageExtension({ mime, url });
                    const result = await tabActions.downloadDataUrl(response.dataUrl, `${filenameBase}.${extension}`);
                    if (!result?.ok) {
                        throw new Error(result?.error || 'Download failed');
                    }
                    toast('Đã tải ảnh', 1200);
                    return;
                } catch {
                    // Rơi xuống phương án dự phòng của trang.
                }

                // Dự phòng 1: fetch blob ngay trên trang rồi tạo object URL —
                // blob: là same-origin nên attribute `download` được tôn trọng,
                // khác với URL gốc cross-origin mà Chromium bỏ qua.
                try {
                    const blob = await fetchImageBlobCapped(url, { credentials: credentialsForUrl(url), cache: 'force-cache' });
                    const blobType = String(blob.type || '').toLowerCase().split(';')[0].trim();
                    if (!blobType.startsWith('image/') || blobType === 'image/svg+xml' || blob.size <= 0) {
                        throw new Error('Unsupported image blob');
                    }
                    const objectUrl = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = objectUrl;
                    a.download = `${filenameBase}.${quickSearch.resolveImageExtension({ mime: blobType, url })}`;
                    a.rel = 'noopener';
                    a.click();
                    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
                    toast('Đang tải ảnh...', 1200);
                    return;
                } catch {
                    // Rơi xuống phương án cuối cùng.
                }

                const opened = await openSearchTab(url);
                toast(opened?.ok ? 'Không tải được, đã mở ảnh trong tab mới' : 'Không tải được và không mở được tab mới', 1500);
            },
            async translateSelectedText(session) {
                const { translate, translateDetailed } = ext.shared.translateCore;
                const text = session.text;
                if (destroyed || !text) {
                    return;
                }

                // Box dùng chung class với Inline Translate, nhưng không phụ thuộc
                // feature đó có bật hay không — tự inject styles khi cần.
                ensureTranslateStyles();

                const selection = window.getSelection();
                const liveAnchor = selection?.anchorNode;
                const fallbackAnchor = typeof session.anchorNode?.isConnected === 'boolean' && session.anchorNode.isConnected ? session.anchorNode : null;
                const anchorNode = liveAnchor || fallbackAnchor;
                const targetNode = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
                if (!targetNode) {
                    return;
                }
                const blockNode = findTranslateBlock(targetNode);
                const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                if (controller) activeTranslateControllers.add(controller);

                try {
                    // Cache/dedup key includes the effective provider so a config change
                    // cannot serve a stale-language/provider result. No explicit target
                    // language is sent ('' = background auto-detects per text, stable).
                    // Residual: until the controller passes getConfig, provider falls back
                    // to '' and a provider-only config change still keys the same — the
                    // entry's returned provider below then re-keys future hits by entry.
                    const effectiveProvider =
                        (() => {
                            try {
                                const cfg = typeof getConfig === 'function' ? getConfig() : null;
                                return cfg?.apiServices?.translate?.activeProvider || cfg?.inlineTranslate?.provider || '';
                            } catch {
                                return '';
                            }
                        })() || '';
                    const cacheKey = `${effectiveProvider}|${text}`;
                    let detailed = getCachedQuickTranslation(cacheKey);
                    // Stored entry was produced by another provider than the one now
                    // effective: treat as miss so the new provider re-translates.
                    if (detailed && effectiveProvider && detailed.provider && detailed.provider !== effectiveProvider) {
                        detailed = null;
                    }
                    if (!detailed) {
                        let pending = quickTranslateInFlight.get(cacheKey);
                        if (!pending) {
                            // Shared request carries NO caller's AbortSignal: aborting one
                            // caller must not poison a deduped second caller. Each caller
                            // races the shared promise against its own signal below.
                            const sharedOptions = { cleanResult: true, offlineBudgetMs: 8000 };
                            pending = (async () =>
                                typeof translateDetailed === 'function'
                                    ? await translateDetailed(text, sharedOptions)
                                    : { translatedText: await translate(text, sharedOptions), provider: '', fallbackReason: '' })();
                            quickTranslateInFlight.set(cacheKey, pending);
                            const clearPending = () => {
                                if (quickTranslateInFlight.get(cacheKey) === pending) quickTranslateInFlight.delete(cacheKey);
                            };
                            pending.then(clearPending, clearPending);
                        }
                        detailed = controller
                            ? await Promise.race([
                                  pending,
                                  new Promise((_, reject) => {
                                      if (controller.signal.aborted) reject(new Error('Aborted'));
                                      else controller.signal.addEventListener?.('abort', () => reject(new Error('Aborted')), { once: true });
                                  })
                              ]).catch((error) => {
                                  if (controller.signal.aborted) return null;
                                  throw error;
                              })
                            : await pending;
                        if (!detailed) return;
                        if (detailed?.translatedText && detailed.translatedText !== text) {
                            setCachedQuickTranslation(cacheKey, {
                                translatedText: detailed.translatedText,
                                provider: detailed?.provider || '',
                                fallbackReason: detailed?.fallbackReason || ''
                            });
                        }
                    }
                    const result = detailed?.translatedText || '';
                    const provider = detailed?.provider || '';
                    const fallbackReason = detailed?.fallbackReason || '';
                    if (destroyed || controller?.signal?.aborted) {
                        return;
                    }
                    if (!result || result === text) {
                        return;
                    }
                    // SPA có thể đã gỡ block trong lúc chờ dịch: chèn vào DOM tách rời thì box
                    // nằm ngoài trang mãi mãi mà không ai thấy, nên bỏ qua nếu block đã rời DOM.
                    if (blockNode.isConnected === false) {
                        return;
                    }

                    // Chỉ gỡ box cũ của Quick Search thuộc cùng block (hoặc box legacy không gắn chủ);
                    // không đụng tới box của Inline Translate dù nằm kề ngay sau block.
                    let sibling = blockNode.nextElementSibling;
                    while (sibling?.classList?.contains('gesture-inline-translate-box')) {
                        const next = sibling.nextElementSibling;
                        const owner = sibling.dataset?.owner ?? sibling.getAttribute?.('data-owner');
                        if (
                            owner !== 'inline-translate' &&
                            (!sibling.__gestureSourceNode || sibling.__gestureSourceNode === blockNode)
                        ) {
                            removeTranslateBox(sibling);
                        }
                        sibling = next;
                    }
                    for (const tracked of [...translateBoxes]) {
                        if (tracked.isConnected === false) translateBoxes.delete(tracked);
                    }

                    const closeBox = () => removeTranslateBox(box);
                    const box = document.createElement('div');
                    box.className = 'gesture-inline-translate-box';
                    if (box.dataset) box.dataset.owner = 'quick-search';
                    box.setAttribute?.('data-owner', 'quick-search');
                    if (provider) box.setAttribute?.('data-provider', provider);
                    if (fallbackReason) box.setAttribute?.('data-fallback-reason', fallbackReason);
                    const titleParts = ['Nhấn để đóng'];
                    if (provider) titleParts.push(`Nguồn: ${provider}`);
                    if (fallbackReason) titleParts.push(`(${fallbackReason})`);
                    box.title = titleParts.join(' · ');
                    // Không đặt role=button/aria-label lên cả box: accessible name sẽ che mất
                    // nội dung bản dịch. Box vẫn focus được để đóng bằng phím, còn <button> đóng
                    // riêng bên trong là affordance điều hướng chuẩn cho keyboard/SR.
                    box.tabIndex = 0;
                    box.addEventListener('click', closeBox);
                    box.addEventListener('keydown', (event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        event.stopPropagation();
                        closeBox();
                    });

                    const content = document.createElement('div');
                    content.className = 'gesture-inline-translate-text';
                    // Region aria-live: điền chữ SAU khi box đã vào DOM để SR thông báo bản dịch.
                    content.setAttribute?.('aria-live', 'polite');
                    content.setAttribute?.('aria-atomic', 'true');
                    box.appendChild(content);

                    const closeButton = document.createElement('button');
                    closeButton.type = 'button';
                    closeButton.className = 'gesture-inline-translate-close';
                    closeButton.textContent = '×';
                    closeButton.title = 'Đóng bản dịch';
                    closeButton.setAttribute?.('aria-label', 'Đóng bản dịch');
                    closeButton.addEventListener('click', (event) => {
                        event.stopPropagation?.();
                        closeBox();
                    });
                    box.appendChild(closeButton);

                    // Đánh dấu node nguồn để orphan observer của Inline Translate
                    // (nếu đang chạy) dọn box khi node gốc bị SPA remove.
                    box.__gestureSourceNode = blockNode;
                    if (blockNode === document.body || blockNode === document.documentElement) {
                        (document.body || document.documentElement).appendChild(box);
                    } else {
                        blockNode.insertAdjacentElement('afterend', box);
                    }
                    translateBoxes.add(box);
                    content.textContent = result;
                    startTranslateOrphanWatcher();
                    // The orphan observer only runs while boxes exist; tell it about this one.
                    ext.inlineTranslate?.dom?.trackOrphanBox?.(box);
                    ext.inlineTranslate?.dom?.watchOrphanBoxes?.();
                } catch (error) {
                    if (destroyed || error?.name === 'AbortError') return;
                    ext.shared.toastCore.createToast('Dịch lỗi, thử lại sau', session.x, session.y, 1800);
                } finally {
                    if (controller) activeTranslateControllers.delete(controller);
                }
            },
            async copyText(value) {
                return await ext.shared.domUtils.copyText(value);
            },
            async copyImage(image, url) {
                if (url && !isAllowedResourceUrl(url)) {
                    throw new Error('Invalid image URL');
                }
                const copyBlob = async (blob) => {
                    if (!blob?.type?.startsWith('image/')) {
                        throw new Error('Clipboard item is not an image');
                    }
                    if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') {
                        throw new Error('Image clipboard is not supported');
                    }
                    const pngBlob = blob.type === 'image/png' ? blob : await convertBlobToPng(blob);
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
                };

                const convertBlobToPng = async (blob) => {
                    const bitmap = await createImageBitmap(blob);
                    try {
                        const { width, height } = scaledCanvasSize(bitmap.width, bitmap.height);
                        const canvas = document.createElement('canvas');
                        canvas.width = width;
                        canvas.height = height;
                        const ctx = canvas.getContext('2d');
                        if (!ctx) {
                            throw new Error('Canvas 2D context is unavailable');
                        }
                        ctx.drawImage(bitmap, 0, 0, width, height);
                        return await new Promise((resolve, reject) => {
                            canvas.toBlob((nextBlob) => {
                                if (nextBlob) resolve(nextBlob);
                                else reject(new Error('Unable to convert image to PNG'));
                            }, 'image/png');
                        });
                    } finally {
                        bitmap.close?.();
                    }
                };

                const copyFromUrl = async (imageUrl) => {
                    const isDataUrl = /^data:/i.test(String(imageUrl || ''));
                    const blob = await fetchImageBlobCapped(
                        imageUrl,
                        isDataUrl ? undefined : { credentials: credentialsForUrl(imageUrl), cache: 'force-cache' }
                    );
                    await copyBlob(blob);
                };

                const copyFromBackground = async () => {
                    const response = await ext.shared.messaging.sendRuntimeMessage(
                        'gesture-ext/fetch-image-data-url',
                        { url },
                        { alwaysResolve: true }
                    );
                    if (!response?.ok || !response.dataUrl) {
                        throw new Error(response?.error || 'Unable to fetch image');
                    }
                    await copyFromUrl(response.dataUrl);
                };

                const copyFromCanvas = async () => {
                    if (!(image instanceof HTMLImageElement)) {
                        throw new Error('No image element');
                    }
                    const { width, height } = scaledCanvasSize(
                        image.naturalWidth || image.width,
                        image.naturalHeight || image.height
                    );
                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;
                    if (!canvas.width || !canvas.height) {
                        throw new Error('Image has no size');
                    }
                    const ctx = canvas.getContext('2d');
                    if (!ctx) {
                        throw new Error('Canvas 2D context is unavailable');
                    }
                    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
                    await copyBlob(blob);
                };

                // Cross-origin: fetch ngay trên trang gần như chắc chắn dính CORS và tốn một
                // mạng fetch vô ích trước khi qua SW — đi SW trước như downloadImage.
                // data:/blob:/same-origin giữ đường fetch trang trước (không tốn round-trip SW).
                const pageFirst =
                    !url || /^data:/i.test(String(url)) || /^blob:/i.test(String(url)) || !isCrossOriginUrl(url);
                const attempts = url
                    ? [...(pageFirst ? [copyFromUrl, copyFromBackground] : [copyFromBackground, copyFromUrl]), copyFromCanvas]
                    : [copyFromCanvas];
                let lastError;
                for (const attempt of attempts) {
                    try {
                        await attempt(url);
                        return;
                    } catch (error) {
                        lastError = error;
                    }
                }
                throw lastError || new Error('Unable to copy image');
            },
            async runOcr(url, x, y) {
                if (url && !isAllowedResourceUrl(url)) {
                    ext.shared.toastCore?.createToast?.('URL ảnh không hợp lệ', x, y, 1500);
                    return;
                }
                try {
                    await ext.shared.ocrCore.extractText(url, x, y);
                } catch {
                    ext.shared.toastCore?.createToast?.('Không trích xuất được văn bản từ ảnh', x, y, 1800);
                }
            }
        };
    };
})();
