(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});
    const floating = ext.shared.floatingCore;
    const { SELECTORS } = youtubeSubtitles;
    const ICONS = floating.icons;

    const getToggleButton = () => document.querySelector(SELECTORS.translateButton);
    const getDefaultTogglePosition = () => ({
        left: Math.max(12, window.innerWidth - 66),
        top: Math.max(12, window.innerHeight - 158)
    });
    const togglePosStorage = floating.createPositionStorage('gesture_youtube_subtitles_toggle_pos_v1', getDefaultTogglePosition());

    // Khi xem fullscreen, chỉ cây con của phần tử fullscreen được vẽ: khung phụ đề phải nằm trong đó,
    // nếu không người xem mất cả phụ đề gốc (đang bị ẩn) lẫn bản dịch.
    const getOverlayHost = () => {
        const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
        return fullscreenElement instanceof HTMLElement && fullscreenElement.tagName !== 'VIDEO' ? fullscreenElement : document.body;
    };

    // Chưa kéo tay (containerPinned=false): khung bám theo player, giữa ngang, trên thanh điều khiển.
    const positionOverPlayer = (container) => {
        const rect = document.querySelector(SELECTORS.player)?.getBoundingClientRect?.();
        if (!rect?.width || !rect?.height) {
            Object.assign(container.style, { left: '50%', right: 'auto', top: 'auto', bottom: '10%', transform: 'translateX(-50%)' });
            return;
        }
        const left = Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth);
        const bottom = Math.max(8, window.innerHeight - rect.bottom) + rect.height * 0.12;
        Object.assign(container.style, {
            left: `${Math.round(left)}px`,
            right: 'auto',
            top: 'auto',
            bottom: `${Math.round(bottom)}px`,
            transform: 'translateX(-50%)'
        });
    };

    const positionPinned = (container, settings) => {
        const align = settings.containerAlignment;
        container.style.left = align === 'right' ? 'auto' : align === 'center' ? '50%' : settings.containerPosition.x;
        container.style.right = align === 'right' ? settings.containerPosition.x : 'auto';
        container.style.top = settings.containerPosition.y.includes('%') ? 'auto' : settings.containerPosition.y;
        container.style.bottom = settings.containerPosition.y.includes('%') ? settings.containerPosition.y : 'auto';
        container.style.transform = align === 'center' ? 'translateX(-50%)' : 'none';
    };

    let appliedVarsKey = '';

    youtubeSubtitles.dom = {
        mountControlButtons({ onToggleTranslate }) {
            floating.ensureSharedActionButtonStyles();
            getToggleButton()?.remove();
            const buttonRef = floating.createActionButton({
                id: 'gesture-youtube-subtitles-toggle',
                className: 'gesture-youtube-subtitles-toggle',
                title: 'Dịch phụ đề',
                ariaLabel: 'Dịch phụ đề',
                htmlContent: ICONS.translate,
                hidden: false,
                parent: document.documentElement,
                position: 'fixed',
                zIndex: '2147483644'
            });
            buttonRef.element.style.touchAction = 'none';

            togglePosStorage
                .load()
                .then(({ left, top }) => {
                    const pos = floating.clampFixedPosition({
                        left,
                        top,
                        width: 46,
                        height: 46,
                        margin: 12
                    });
                    buttonRef.setPosition(pos.left, pos.top);
                })
                .catch(() => {
                    // Context bị invalidate (extension vừa reload, tab chưa F5)
                    // hoặc storage tạm lỗi: bỏ qua, nút vẫn ở vị trí mặc định.
                });

            floating.bindDragBehavior({
                target: buttonRef.element,
                threshold: 4,
                getInitialPosition: () => ({
                    left: buttonRef.element.getBoundingClientRect().left,
                    top: buttonRef.element.getBoundingClientRect().top
                }),
                onMove: ({ event, deltaX, deltaY, origin }) => {
                    floating.stopFloatingEvent(event);
                    const next = floating.clampFixedPosition({
                        left: origin.left + deltaX,
                        top: origin.top + deltaY,
                        width: 46,
                        height: 46,
                        margin: 12
                    });
                    buttonRef.setPosition(next.left, next.top);
                    buttonRef.element.classList.add('is-dragging');
                },
                onDragEnd: () => {
                    buttonRef.element.classList.remove('is-dragging');
                    const rect = buttonRef.element.getBoundingClientRect();
                    togglePosStorage.save(rect.left, rect.top);
                },
                onClick: ({ event }) => {
                    floating.stopFloatingEvent(event);
                    onToggleTranslate();
                }
            });

            buttonRef.element.addEventListener(
                'pointerdown',
                (event) => {
                    floating.stopFloatingEvent(event);
                },
                true
            );
        },
        setTranslateButtonState(enabled) {
            const button = getToggleButton();
            if (!button) {
                return;
            }
            button.classList.toggle('is-active', enabled);
            button.innerHTML = enabled ? ICONS.translateActive : ICONS.translate;
            button.title = enabled ? 'Tắt dịch (⌥T / Alt+T)' : 'Dịch phụ đề (⌥T / Alt+T)';
            button.setAttribute('aria-label', enabled ? 'Tắt dịch phụ đề' : 'Dịch phụ đề');
        },
        removeTranslateButtons() {
            getToggleButton()?.remove();
        },
        ensureSubtitleContainer() {
            let container = document.querySelector(SELECTORS.container);
            if (container) {
                return container;
            }
            container = document.createElement('div');
            container.id = 'yt-bilingual-subtitles';
            container.innerHTML = '<div class="sub-original"></div><div class="sub-translated"></div>';
            getOverlayHost().appendChild(container);
            return container;
        },
        removeSubtitleContainer() {
            document.querySelector(SELECTORS.container)?.remove();
        },
        // Theo fullscreen: chuyển khung phụ đề vào/ra phần tử fullscreen rồi đặt lại vị trí.
        bindOverlayHost(getSettings) {
            const onFullscreenChange = () => {
                const container = document.querySelector(SELECTORS.container);
                if (!container) return;
                const host = getOverlayHost();
                if (container.parentNode !== host) host.appendChild(container);
                youtubeSubtitles.dom.repositionContainer(getSettings());
            };
            document.addEventListener('fullscreenchange', onFullscreenChange);
            document.addEventListener('webkitfullscreenchange', onFullscreenChange);
            return () => {
                document.removeEventListener('fullscreenchange', onFullscreenChange);
                document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
            };
        },
        repositionContainer(settings) {
            const container = document.querySelector(SELECTORS.container);
            if (!container || !settings) return;
            if (settings.containerPinned) positionPinned(container, settings);
            else positionOverPlayer(container);
        },
        setPlayerTranslating(active) {
            const player = document.querySelector(SELECTORS.player);
            if (player) {
                player.classList.toggle('yt-translating', active);
            }
            document.documentElement.classList.toggle('ext-yt-translating', active);
            document.body?.classList.toggle('ext-yt-translating', active);
        },
        ensureStyles() {
            if (document.getElementById('gesture-youtube-subtitles-style')) {
                return;
            }
            const style = document.createElement('style');
            style.id = 'gesture-youtube-subtitles-style';
            style.textContent = `
                :root {
                    --ext-yt-font-size: 16px;
                    --ext-yt-translated-font-size: 16px;
                    --ext-yt-original-color: #ffffff;
                    --ext-yt-translated-color: #0e8cecff;
                }
                #gesture-youtube-subtitles-toggle {
                    z-index: 2147483644;
                }
                #gesture-youtube-subtitles-toggle svg,
                #gesture-youtube-subtitles-toggle > * {
                    width: 28px !important;
                    height: 28px !important;
                }
                .yt-translating .ytp-caption-window-container,
                .yt-translating .caption-window,
                .yt-translating .captions-text,
                .yt-translating .ytp-caption-segment,
                .ext-yt-translating .ytp-caption-window-container,
                .ext-yt-translating .caption-window,
                .ext-yt-translating .captions-text,
                .ext-yt-translating .ytp-caption-segment {
                    opacity: 0 !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                    display: none !important;
                }
                #yt-bilingual-subtitles {
                    position: fixed !important;
                    z-index: 9998 !important;
                    display: inline-flex !important;
                    flex-direction: column !important;
                    gap: 4px !important;
                    min-width: 200px !important;
                    max-width: 90% !important;
                    padding: 8px 12px !important;
                    border-radius: 6px !important;
                    background: rgba(8, 8, 8, 0.85) !important;
                    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3) !important;
                    backdrop-filter: blur(4px) !important;
                    cursor: move !important;
                    user-select: none !important;
                    touch-action: none !important;
                    -webkit-user-select: none !important;
                }
                #yt-bilingual-subtitles:hover {
                    background: rgba(15, 15, 15, 0.9) !important;
                }
                #yt-bilingual-subtitles.yt-sub-dragging {
                    opacity: 0.8 !important;
                    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4) !important;
                    z-index: 9999 !important;
                }
                #yt-bilingual-subtitles .sub-original {
                    color: var(--ext-yt-original-color) !important;
                    font-size: var(--ext-yt-font-size) !important;
                    line-height: 1.3 !important;
                    text-shadow: 1px 1px 3px rgba(0, 0, 0, 0.9) !important;
                    white-space: normal !important;
                    word-wrap: break-word !important;
                }
                #yt-bilingual-subtitles .sub-translated {
                    color: var(--ext-yt-translated-color) !important;
                    font-size: var(--ext-yt-translated-font-size) !important;
                    line-height: 1.3 !important;
                    text-shadow: 1px 1px 3px rgba(0, 0, 0, 0.9) !important;
                    white-space: normal !important;
                    word-wrap: break-word !important;
                }
                #yt-bilingual-subtitles .sub-translated.sub-error {
                    color: #ffb347 !important;
                }
                #yt-bilingual-subtitles .sub-translated.sub-stale {
                    opacity: 0.5 !important;
                }
            `;
            (document.head || document.documentElement).appendChild(style);
        },
        applySettingsStyles(settings) {
            // Gọi mỗi lần có câu mới: chỉ ghi biến CSS lên <html> khi giá trị thật sự đổi.
            const varsKey = [settings.fontSize, settings.translatedFontSize, settings.originalColor, settings.translatedColor].join('|');
            if (varsKey !== appliedVarsKey) {
                appliedVarsKey = varsKey;
                const style = document.documentElement.style;
                style.setProperty('--ext-yt-font-size', `${settings.fontSize}px`);
                style.setProperty('--ext-yt-translated-font-size', `${settings.translatedFontSize}px`);
                style.setProperty('--ext-yt-original-color', settings.originalColor);
                style.setProperty('--ext-yt-translated-color', settings.translatedColor);
            }
            youtubeSubtitles.dom.repositionContainer(settings);
        },
        makeContainerDraggable(container, persistSettings) {
            if (container.dataset.extDragMounted === 'true') {
                return;
            }
            container.dataset.extDragMounted = 'true';
            floating.bindDragBehavior({
                target: container,
                threshold: 3,
                getInitialPosition: () => {
                    const rect = container.getBoundingClientRect();
                    return { left: rect.left, top: rect.top };
                },
                onMove: ({ event, deltaX, deltaY, origin }) => {
                    if (window.getSelection()?.toString()) {
                        return;
                    }
                    event.preventDefault();
                    // Luôn đặt theo cạnh trái/trên: vị trí lưu lại khôi phục đúng chỗ, không lật hay giật nửa khung.
                    const nextLeft = Math.max(0, Math.min(origin.left + deltaX, window.innerWidth - container.offsetWidth));
                    const nextTop = Math.max(0, Math.min(origin.top + deltaY, window.innerHeight - container.offsetHeight));
                    container.classList.add('yt-sub-dragging');
                    Object.assign(container.style, {
                        left: `${nextLeft}px`,
                        right: 'auto',
                        top: `${nextTop}px`,
                        bottom: 'auto',
                        transform: 'none'
                    });
                    container.dataset.dragLeft = String(nextLeft);
                    container.dataset.dragTop = String(nextTop);
                },
                onDragEnd: () => {
                    container.classList.remove('yt-sub-dragging');
                    if (container.dataset.dragLeft && container.dataset.dragTop) {
                        persistSettings({
                            containerPosition: {
                                x: `${container.dataset.dragLeft}px`,
                                y: `${container.dataset.dragTop}px`
                            },
                            containerAlignment: 'left',
                            // Đã kéo tay: giữ đúng chỗ người dùng đặt, không bám theo player nữa.
                            containerPinned: true
                        }).catch(() => {});
                    }
                }
            });
        }
    };
})();
