(() => {
    const ext = globalThis.GestureExtension;
    const forum = (ext.forum = ext.forum || {});
    const { debounce } = ext.shared.runtime;
    const { getForumConfig } = ext.shared.config;
    const { createMasonry, destroyMasonry, selectors } = ext.features.forumLayout;

    forum.createController = ({ getConfig }) => {
        const html = document.documentElement;
        let currentConfig = getForumConfig(getConfig(), location.host);
        let activeWrappers = [];
        let styleNode = null;
        let observer = null;
        let initialized = false;
        let destroyed = false;
        let revealTimer = null;
        let earlyStyleRemovalTimer = null;
        let startTimer = null;
        let domReadyHandler = null;
        let loadHandler = null;
        let resizeBound = false;
        let observerActive = false;
        let applyingLayout = false;
        let lastSyncedCacheKey = '';
        let detectionRetryTimer = null;
        let detectionAttempts = 0;
        let activated = false;

        // Cờ đánh dấu layout đang tự dời node: observer bỏ qua các mutation do chính layout gây ra.
        // MutationObserver luôn giao bản ghi ở microtask sau, nên cờ đặt-tắt đồng bộ vô tác dụng với
        // mutation của chính mình. Ngắt observer trước khi dời node và nối lại sau khi kèm takeRecords()
        // để vứt bản ghi tự gây ra; cờ sync chỉ còn là lớp chạn phụ cho observer chưa được tạo.
        const withApplyingLayout = (fn) => {
            const previous = applyingLayout;
            const wasObserving = !!observer && observerActive;
            if (wasObserving) observer.disconnect();
            applyingLayout = true;
            try {
                return fn();
            } finally {
                applyingLayout = previous;
                if (wasObserving && observer && !destroyed) {
                    try {
                        // Residual limit: takeRecords() also discards any external mutations
                        // queued during the disconnect (e.g. a connectedCallback). Re-applying
                        // on every discarded batch would loop on our own layout mutations, so
                        // those records stay dropped; the next relevant mutation re-syncs.
                        observer.takeRecords?.();
                    } catch {
                        // Observer giả lập không có takeRecords: bỏ qua, cờ applyingLayout đã reset.
                    }
                    if (document.body) {
                        observer.observe(document.body, { childList: true, subtree: true });
                        observerActive = true;
                    } else {
                        observerActive = false;
                    }
                }
            }
        };

        const isXenForoDocument = () => {
            const generator = document.querySelector('meta[name="generator" i]')?.getAttribute('content') || '';
            if (/xenforo/i.test(generator)) {
                return true;
            }
            const html = document.documentElement;
            if (html?.dataset?.template || html?.getAttribute('data-template')) {
                return true;
            }
            if (document.body?.dataset?.template || document.querySelector('html[data-xf-app], html[data-xf-click]')) {
                return true;
            }
            return Boolean(
                document.querySelector(
                    '.p-pageWrapper, .p-body-inner, .p-body-main, .p-body-content, .structItemContainer, .block--messages, .block-body, article.message--post, article.message, [data-template], [data-xf-click], [data-xf-init]'
                )
            );
        };

        const injectStyles = () => {
            if (styleNode) return;
            styleNode = document.createElement('style');
            styleNode.id = 'gesture-ext-forum-styles';
            styleNode.textContent = ext.features.forumStyles.css;
            (document.head || document.documentElement).appendChild(styleNode);
        };

        const syncCache = () => {
            // Bỏ qua ghi lặp lại khi config không đổi (resize/observer spam).
            const cacheKey = JSON.stringify(currentConfig);
            if (cacheKey === lastSyncedCacheKey) return;
            lastSyncedCacheKey = cacheKey;
            ext.forumCache.write(location.host, currentConfig);
        };

        const showContent = () => {
            if (destroyed) return;
            clearTimeout(revealTimer);
            revealTimer = null;

            if (!html.classList.contains('fs-loading')) return;
            html.classList.remove('fs-loading');
            html.classList.add('fs-ready');

            clearTimeout(earlyStyleRemovalTimer);
            earlyStyleRemovalTimer = window.setTimeout(() => {
                earlyStyleRemovalTimer = null;
                if (destroyed) return;
                ext.forumEarlyStyle.remove();
            }, currentConfig.fadeTime + 50);
        };

        const scheduleRevealFallback = () => {
            if (!html.classList.contains('fs-loading') || revealTimer) return;
            revealTimer = window.setTimeout(
                () => {
                    revealTimer = null;
                    showContent();
                },
                Math.max(350, currentConfig.initDelay + currentConfig.fadeTime + 500)
            );
        };

        const shouldActivate = () => {
            if (!currentConfig.enabled) return false;
            if (innerWidth <= innerHeight) return false;
            if (typeof window.matchMedia === 'function') {
                try {
                    return window.matchMedia(`(min-width: ${currentConfig.minWidth}px)`).matches;
                } catch {
                    return innerWidth >= currentConfig.minWidth;
                }
            }
            return innerWidth >= currentConfig.minWidth;
        };

        const elementMatchesLayout = (element) => {
            if (!(element instanceof Element)) return false;
            return selectors.some(({ container, items }) => {
                try {
                    return !!element.matches?.(container) || !!element.matches?.(items);
                } catch {
                    return false;
                }
            });
        };

        // Chỉ xét node trực tiếp + mutation.target/cha trực tiếp, không quét querySelector cả cây con
        // của mọi node trong batch (trang dài + quảng cáo xoay khiến phần quét đó rất đắt). Giới hạn còn
        // lại: một fragment chèn sâu chứa container ở tầng dưới không bị phát hiện qua đường này.
        const canMutationAffectForumLayout = (node, mutationTarget) => {
            if (elementMatchesLayout(mutationTarget)) return true;
            if (mutationTarget instanceof Element && elementMatchesLayout(mutationTarget.parentElement)) return true;
            if (!(node instanceof Element)) return false;
            if (elementMatchesLayout(node)) return true;
            return elementMatchesLayout(node.parentElement);
        };

        const setObserverActive = (enabled) => {
            if (!observer) return;
            if (enabled && !observerActive && document.body) {
                observer.observe(document.body, { childList: true, subtree: true });
                observerActive = true;
                return;
            }
            if (!enabled && observerActive) {
                observer.disconnect();
                observerActive = false;
            }
        };

        const removeMasonry = () =>
            withApplyingLayout(() => {
                activeWrappers.forEach(destroyMasonry);
                activeWrappers = [];
                html.classList.remove('fs-active', 'fs-wide');
                html.style.removeProperty('--fs-gap');
            });

        const applyMasonry = () =>
            withApplyingLayout(() => {
                if (!shouldActivate()) return false;

                injectStyles();
                html.classList.add('fs-active');
                html.classList.toggle('fs-wide', !!currentConfig.wide);
                html.style.setProperty('--fs-gap', `${currentConfig.gap}px`);

                let applied = false;

                selectors.forEach(({ container, items }) => {
                    document.querySelectorAll(container).forEach((element) => {
                        if (element.classList.contains('fs-original-hidden')) return;
                        let instance;
                        try {
                            instance = createMasonry(element, items);
                        } catch (error) {
                            // createMasonry đã rollback phần tử này; lỗi một container không được phá các container còn lại.
                            console.warn('[GestureExtension] forum layout apply failed for a container', error);
                            return;
                        }
                        if (instance) {
                            activeWrappers.push(instance);
                            applied = true;
                        }
                    });
                });

                // Không dựng được cột nào và cũng không còn wrapper cũ nào: gỡ luôn dấu vết
                // fs-active/fs-wide (ẩn sidebar, ép rộng trang) thay vì để chúng bám theo trang.
                if (!applied && !activeWrappers.length) {
                    html.classList.remove('fs-active', 'fs-wide');
                    html.style.removeProperty('--fs-gap');
                }

                return applied;
            });

        const refresh = () => {
            removeMasonry();
            syncCache();

            if (!shouldActivate()) {
                setObserverActive(false);
                showContent();
                return false;
            }

            const applied = applyMasonry();
            ensureObserver();
            setObserverActive(true);
            if (applied || document.readyState === 'complete') {
                showContent();
            } else {
                scheduleRevealFallback();
            }

            return applied;
        };

        // Resize khi layout vẫn bật chỉ cân lại cột; đổi trạng thái bật/tắt thì dựng lại như cũ.
        const onResize = debounce(() => {
            if (destroyed) return;
            if (shouldActivate() && activeWrappers.length) {
                withApplyingLayout(() => {
                    activeWrappers.forEach((instance) => {
                        if (instance.wrapper.isConnected) instance.rebalance();
                    });
                });
                return;
            }
            refresh();
        }, 180);

        // Số bài vừa được xếp vào cột từ các container đang ẩn.
        const absorbNewPosts = () =>
            withApplyingLayout(() => {
                let absorbed = 0;
                activeWrappers.forEach((instance) => {
                    if (instance.container.isConnected) absorbed += instance.absorbNewItems();
                });
                return absorbed;
            });

        const debouncedApply = debounce(() => {
            if (destroyed) return;
            if (!shouldActivate()) {
                setObserverActive(false);
                showContent();
                return;
            }

            // Bài XenForo chèn vào container đang ẩn (trả lời nhanh, tin mới) phải được xếp cột trước khi áp layout.
            if (absorbNewPosts() > 0) showContent();

            const applied = applyMasonry();
            ensureObserver();
            setObserverActive(true);
            if (applied) {
                showContent();
            } else {
                scheduleRevealFallback();
            }
        }, 250);

        const ensureObserver = () => {
            if (observer || !document.body) return;
            observer = new MutationObserver((mutations) => {
                if (applyingLayout) return;
                if (!shouldActivate()) return;
                const hasRelevantMutation = mutations.some((mutation) => {
                    for (const node of mutation.addedNodes) {
                        if (canMutationAffectForumLayout(node, mutation.target)) return true;
                    }
                    for (const node of mutation.removedNodes) {
                        if (canMutationAffectForumLayout(node, mutation.target)) return true;
                    }
                    return false;
                });
                if (hasRelevantMutation) {
                    debouncedApply();
                }
            });
            setObserverActive(shouldActivate());
        };

        const removeLifecycleListeners = () => {
            if (domReadyHandler) {
                document.removeEventListener('DOMContentLoaded', domReadyHandler);
                domReadyHandler = null;
            }
            if (loadHandler) {
                window.removeEventListener('load', loadHandler);
                loadHandler = null;
            }
            if (resizeBound) {
                window.removeEventListener('resize', onResize);
                resizeBound = false;
            }
        };

        // Thử lại phát hiện XenForo có giới hạn (20 lần x 500ms) cho trang SPA/Turbo biến thành
        // XF sau khi load; onConfigChange cũng gọi lại để kích hoạt muộn khi đã đủ điều kiện.
        const scheduleDetectionRetry = () => {
            if (destroyed || activated || detectionRetryTimer != null) return;
            if (detectionAttempts >= 20) detectionAttempts = 0;
            detectionRetryTimer = window.setTimeout(() => {
                detectionRetryTimer = null;
                if (destroyed || activated) return;
                if (isXenForoDocument()) {
                    activate();
                    return;
                }
                detectionAttempts += 1;
                if (detectionAttempts < 20) scheduleDetectionRetry();
            }, 500);
        };

        const activate = () => {
            if (destroyed || activated) return;
            activated = true;
            detectionAttempts = 0;
            if (detectionRetryTimer != null) {
                clearTimeout(detectionRetryTimer);
                detectionRetryTimer = null;
            }
            syncCache();
            if (currentConfig.enabled) {
                injectStyles();
                scheduleRevealFallback();
                loadHandler = showContent;
                window.addEventListener('load', loadHandler, { once: true });
            } else {
                ext.forumEarlyStyle.remove();
            }

            startTimer = window.setTimeout(() => {
                startTimer = null;
                if (destroyed) return;
                refresh();
                ensureObserver();
            }, currentConfig.initDelay);

            if (!resizeBound) {
                window.addEventListener('resize', onResize, { passive: true });
                resizeBound = true;
            }
        };

        const start = () => {
            if (initialized) return;
            initialized = true;
            // Tells the early-hide script it must not hide the page any more.
            forum.started = true;

            if (!isXenForoDocument()) {
                ext.forumEarlyStyle.remove();
                scheduleDetectionRetry();
                return;
            }
            activate();
        };

        if (document.readyState === 'loading') {
            domReadyHandler = () => {
                domReadyHandler = null;
                start();
            };
            document.addEventListener('DOMContentLoaded', domReadyHandler, { once: true });
        } else {
            start();
        }

        return {
            onConfigChange(nextConfig) {
                if (destroyed || !initialized) return;
                const previousKey = JSON.stringify(currentConfig);
                currentConfig = getForumConfig(nextConfig, location.host);
                if (!isXenForoDocument()) {
                    scheduleDetectionRetry();
                    return;
                }
                if (!activated) {
                    activate();
                    return;
                }
                if (JSON.stringify(currentConfig) === previousKey) return;
                syncCache();
                refresh();
            },
            destroy() {
                destroyed = true;
                onResize.cancel?.();
                debouncedApply.cancel?.();
                clearTimeout(revealTimer);
                revealTimer = null;
                clearTimeout(earlyStyleRemovalTimer);
                earlyStyleRemovalTimer = null;
                clearTimeout(startTimer);
                startTimer = null;
                clearTimeout(detectionRetryTimer);
                detectionRetryTimer = null;
                removeLifecycleListeners();
                removeMasonry();
                setObserverActive(false);
                observer?.disconnect();
                observer = null;
                observerActive = false;
                initialized = false;
                // Gỡ mọi dấu vết start() để lại trên trang: style đã inject, early-hide style và các class
                // fs-loading/fs-ready (nằm ngoài removeMasonry). Không gỡ thì trang có thể kẹt ở opacity:0.
                styleNode?.remove();
                styleNode = null;
                document.getElementById?.('gesture-ext-forum-styles')?.remove();
                ext.forumEarlyStyle?.remove?.();
                document.getElementById?.(ext.forumEarlyStyle?.EARLY_STYLE_ID || 'gesture-ext-forum-early-style')?.remove();
                html.classList.remove('fs-loading', 'fs-ready');
            }
        };
    };
})();
