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
    // Nút đọc phụ đề nổi riêng (đọc được bật/tắt độc lập với hiện chữ dịch): mặc định nằm ngay trên nút dịch.
    const getDefaultTtsTogglePosition = () => ({
        left: Math.max(12, window.innerWidth - 66),
        top: Math.max(12, window.innerHeight - 214)
    });
    const ttsPosStorage = floating.createPositionStorage('gesture_youtube_subtitles_tts_pos_v1', getDefaultTtsTogglePosition());
    const getFloatingTtsButton = () => document.querySelector(SELECTORS.ttsButton);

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

    // Nút bật/tắt đọc phụ đề nằm trong khung phụ đề nổi. Trạng thái giữ ở đây vì khung bị gỡ/tạo lại theo caption.
    const TTS_ICON_ON =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>';
    const TTS_ICON_OFF =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"></path><path d="m16 9 5 6"></path><path d="m21 9-5 6"></path></svg>';
    const ttsButtonState = {
        enabled: false,
        speaking: false,
        error: '',
        available: true,
        rate: 1.5,
        onToggle: null,
        onRate: null
    };
    const CONTROL_ATTRIBUTE = 'data-sub-control';

    const renderTtsButton = (button) => {
        if (!button) return;
        const { enabled, speaking, error, available } = ttsButtonState;
        button.hidden = !available;
        button.classList.toggle('is-active', enabled);
        button.classList.toggle('is-error', enabled && !!error);
        // Chỉ đổi icon khi trạng thái bật/tắt đổi: vẽ lại mỗi câu đọc sẽ làm icon chớp.
        const iconKey = enabled ? 'on' : 'off';
        if (button.dataset.ttsIcon !== iconKey) {
            button.dataset.ttsIcon = iconKey;
            button.innerHTML = enabled ? TTS_ICON_ON : TTS_ICON_OFF;
        }
        const title = !enabled
            ? 'Đọc phụ đề: đang tắt (bấm để bật)'
            : error
              ? `Đọc phụ đề lỗi: ${error}`
              : speaking
                ? 'Đang đọc phụ đề (bấm để tắt)'
                : 'Đọc phụ đề: đang bật (bấm để tắt)';
        button.title = title;
        button.setAttribute('aria-label', title);
        button.setAttribute('aria-pressed', String(enabled));
    };
    const getTtsButton = () => document.querySelector(SELECTORS.container)?.querySelector('.sub-tts') || null;
    const getTtsRateButton = () => document.querySelector(SELECTORS.container)?.querySelector('.sub-tts-rate') || null;

    const renderTtsRateButton = (button) => {
        if (!button) return;
        const { enabled, available, rate } = ttsButtonState;
        button.hidden = !available;
        button.classList.toggle('is-active', enabled);
        button.textContent = `${Number(rate.toFixed(2))}×`;
        const title = `Tốc độ đọc ${Number(rate.toFixed(2))}× (bấm để đổi)`;
        button.title = title;
        button.setAttribute('aria-label', title);
    };

    // Nút con của khung: tự bắt pointerdown, khung không được bắt đầu kéo thả từ đây.
    const createControlButton = (className, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.classList.add(className);
        button.setAttribute(CONTROL_ATTRIBUTE, '');
        button.addEventListener('pointerdown', (event) => event.stopPropagation());
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            onClick();
        });
        return button;
    };

    // Nút nổi kéo được, nhớ vị trí; bấm (không kéo) gọi onClick. Dùng cho nút dịch và nút đọc.
    const mountFloatingButton = ({ id, className, title, htmlContent, storage, onClick }) => {
        const buttonRef = floating.createActionButton({
            id,
            className,
            title,
            ariaLabel: title,
            htmlContent,
            hidden: false,
            parent: document.documentElement,
            position: 'fixed',
            zIndex: '2147483644'
        });
        buttonRef.element.style.touchAction = 'none';

        storage
            .load()
            .then(({ left, top }) => {
                const pos = floating.clampFixedPosition({ left, top, width: 46, height: 46, margin: 12 });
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
                storage.save(rect.left, rect.top);
            },
            onClick: ({ event }) => {
                floating.stopFloatingEvent(event);
                onClick();
            }
        });

        buttonRef.element.addEventListener(
            'pointerdown',
            (event) => {
                floating.stopFloatingEvent(event);
            },
            true
        );
        return buttonRef;
    };

    youtubeSubtitles.dom = {
        mountControlButtons({ onToggleTranslate, onToggleTts }) {
            floating.ensureSharedActionButtonStyles();
            getToggleButton()?.remove();
            getFloatingTtsButton()?.remove();
            mountFloatingButton({
                id: 'gesture-youtube-subtitles-toggle',
                className: 'gesture-youtube-subtitles-toggle',
                title: 'Dịch phụ đề',
                htmlContent: ICONS.translate,
                storage: togglePosStorage,
                onClick: onToggleTranslate
            });
            if (onToggleTts) {
                const ttsRef = mountFloatingButton({
                    id: 'gesture-youtube-subtitles-tts-toggle',
                    className: 'gesture-youtube-subtitles-toggle',
                    title: 'Đọc phụ đề',
                    htmlContent: TTS_ICON_OFF,
                    storage: ttsPosStorage,
                    onClick: onToggleTts
                });
                renderTtsButton(ttsRef.element);
            }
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
            getFloatingTtsButton()?.remove();
        },
        ensureSubtitleContainer() {
            let container = document.querySelector(SELECTORS.container);
            if (container) {
                return container;
            }
            container = document.createElement('div');
            container.id = 'yt-bilingual-subtitles';
            container.innerHTML = '<div class="sub-original"></div><div class="sub-translated"></div>';
            const ttsButton = createControlButton('sub-tts', () => ttsButtonState.onToggle?.());
            const rateButton = createControlButton('sub-tts-rate', () => ttsButtonState.onRate?.());
            renderTtsButton(ttsButton);
            renderTtsRateButton(rateButton);
            container.append(ttsButton, rateButton);
            getOverlayHost().appendChild(container);
            return container;
        },
        // Controller đăng ký hàm bật/tắt; nút luôn phản ánh trạng thái đã đặt dù khung đang có hay không.
        setTtsToggleHandler(handler) {
            ttsButtonState.onToggle = handler;
        },
        setTtsRateHandler(handler) {
            ttsButtonState.onRate = handler;
        },
        setTtsButtonState({ enabled, speaking, error, available, rate } = {}) {
            if (enabled !== undefined) ttsButtonState.enabled = !!enabled;
            if (speaking !== undefined) ttsButtonState.speaking = !!speaking;
            if (error !== undefined) ttsButtonState.error = String(error || '');
            if (available !== undefined) ttsButtonState.available = !!available;
            if (rate !== undefined && Number.isFinite(Number(rate))) ttsButtonState.rate = Number(rate);
            renderTtsButton(getTtsButton());
            renderTtsRateButton(getTtsRateButton());
            renderTtsButton(getFloatingTtsButton());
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
                #gesture-youtube-subtitles-toggle > *,
                #gesture-youtube-subtitles-tts-toggle svg,
                #gesture-youtube-subtitles-tts-toggle > * {
                    width: 28px !important;
                    height: 28px !important;
                }
                #gesture-youtube-subtitles-tts-toggle {
                    z-index: 2147483644;
                }
                #gesture-youtube-subtitles-tts-toggle[hidden] {
                    display: none !important;
                }
                #gesture-youtube-subtitles-tts-toggle.is-error {
                    background: #d93025 !important;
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
                #yt-bilingual-subtitles .sub-tts {
                    position: absolute !important;
                    top: -12px !important;
                    left: -12px !important;
                    width: 26px !important;
                    height: 26px !important;
                    padding: 0 !important;
                    display: inline-flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                    border: 1px solid rgba(255, 255, 255, 0.25) !important;
                    border-radius: 50% !important;
                    background: rgba(40, 40, 40, 0.92) !important;
                    color: rgba(255, 255, 255, 0.65) !important;
                    cursor: pointer !important;
                    opacity: 0.85 !important;
                }
                #yt-bilingual-subtitles .sub-tts[hidden],
                #yt-bilingual-subtitles .sub-tts-rate[hidden] {
                    display: none !important;
                }
                #yt-bilingual-subtitles .sub-tts-rate {
                    position: absolute !important;
                    top: -12px !important;
                    left: 20px !important;
                    height: 26px !important;
                    min-width: 38px !important;
                    padding: 0 8px !important;
                    display: inline-flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                    border: 1px solid rgba(255, 255, 255, 0.25) !important;
                    border-radius: 13px !important;
                    background: rgba(40, 40, 40, 0.92) !important;
                    color: rgba(255, 255, 255, 0.65) !important;
                    font: 600 12px/1 Inter, Arial, sans-serif !important;
                    cursor: pointer !important;
                    opacity: 0.85 !important;
                }
                #yt-bilingual-subtitles .sub-tts-rate:hover {
                    opacity: 1 !important;
                    color: #fff !important;
                }
                #yt-bilingual-subtitles .sub-tts-rate.is-active {
                    color: #8fd0ff !important;
                    border-color: #0e8cef !important;
                }
                #yt-bilingual-subtitles .sub-tts:hover {
                    opacity: 1 !important;
                    color: #fff !important;
                }
                #yt-bilingual-subtitles .sub-tts.is-active {
                    background: #0e8cef !important;
                    border-color: #0e8cef !important;
                    color: #fff !important;
                }
                #yt-bilingual-subtitles .sub-tts.is-error {
                    background: #d93025 !important;
                    border-color: #d93025 !important;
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
                shouldStart: (event) => !event.target?.closest?.(`[${CONTROL_ATTRIBUTE}]`),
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
