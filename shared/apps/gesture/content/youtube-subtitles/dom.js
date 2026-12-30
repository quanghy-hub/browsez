    // Teardown của từng nút nổi theo id: bindDragBehavior trả hàm unbind, phải giữ lại để gỡ khi
    // nút bị thay/gỡ (removeTranslateButtons, remount) thay vì chỉ xoá node.
    const floatingButtonTeardowns = new Map();
    const teardownFloatingButton = (id) => {
        const teardown = floatingButtonTeardowns.get(id);
        if (!teardown) return;
        floatingButtonTeardowns.delete(id);
        teardown();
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
            // Gắn vào overlay host hiện tại (phần tử fullscreen khi đang fullscreen) để nút
            // không bị mất khi xem toàn màn hình; bindOverlayHost chuyển nút theo mỗi lần đổi.
            parent: getOverlayHost(),
            position: 'fixed',
            zIndex: '2147483644'
        });
        buttonRef.element.style.touchAction = 'none';
        // load() bất đồng bộ: nếu người dùng đã kéo (interacted) hoặc nút đã bị gỡ/thay
        // (tornDown / detached) trước khi nó resolve thì không được ghi đè vị trí mới hơn.
        let interacted = false;
        let tornDown = false;

        storage
            .load()
            .then(({ left, top }) => {
                if (tornDown || interacted || buttonRef.element.isConnected === false) return;
                const pos = floating.clampFixedPosition({ left, top, width: 46, height: 46, margin: 12 });
                buttonRef.setPosition(pos.left, pos.top);
            })
            .catch(() => {
                // Context bị invalidate (extension vừa reload, tab chưa F5)
                // hoặc storage tạm lỗi: bỏ qua, nút vẫn ở vị trí mặc định.
            });

        const unbindDrag = floating.bindDragBehavior({
            target: buttonRef.element,
            threshold: 4,
            getInitialPosition: () => ({
                left: buttonRef.element.getBoundingClientRect().left,
                top: buttonRef.element.getBoundingClientRect().top
            }),
            onMove: ({ event, deltaX, deltaY, origin }) => {
                interacted = true;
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

        const onPointerDownGuard = (event) => {
            floating.stopFloatingEvent(event);
        };
        buttonRef.element.addEventListener('pointerdown', onPointerDownGuard, true);
        floatingButtonTeardowns.set(id, () => {
            tornDown = true;
            if (typeof unbindDrag === 'function') {
                try {
                    unbindDrag();
                } catch {
                    /* ignore */
                }
            }
            if (typeof buttonRef.element.removeEventListener === 'function') {
                buttonRef.element.removeEventListener('pointerdown', onPointerDownGuard, true);
            }
        });
        return buttonRef;
    };

    youtubeSubtitles.dom = {
        mountControlButtons({ onToggleTranslate, onToggleTts }) {
            floating.ensureSharedActionButtonStyles();
            youtubeSubtitles.dom.removeTranslateButtons();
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
            const active = !!enabled;
            button.classList.toggle('is-active', active);
            button.innerHTML = active ? ICONS.translateActive : ICONS.translate;
            button.title = active ? 'Tắt dịch (⌥T / Alt+T)' : 'Dịch phụ đề (⌥T / Alt+T)';
            button.setAttribute('aria-label', active ? 'Tắt dịch phụ đề' : 'Dịch phụ đề');
            button.setAttribute('aria-pressed', active ? 'true' : 'false');
        },
        removeTranslateButtons() {
            teardownFloatingButton('gesture-youtube-subtitles-toggle');
            teardownFloatingButton('gesture-youtube-subtitles-tts-toggle');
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
            const container = document.querySelector(SELECTORS.container);
            if (!container) return;
            // Gỡ binding kéo thả/phím của khung (giữ ở dom-drag) cùng lúc xoá node.
            const cleanupDrag = container.__extCleanupDrag;
            if (typeof cleanupDrag === 'function') {
                container.__extCleanupDrag = null;
                try {
                    cleanupDrag();
                } catch {
                    /* ignore */
                }
            }
            container.remove();
        },
        // Theo fullscreen: chuyển khung phụ đề vào/ra phần tử fullscreen rồi đặt lại vị trí.
        bindOverlayHost(getSettings) {
            const onFullscreenChange = () => {
                const host = getOverlayHost();
                if (!host) return;
                // Cả hai nút nổi phải theo vào/ra fullscreen cùng khung phụ đề.
                for (const node of [document.querySelector(SELECTORS.container), getToggleButton(), getFloatingTtsButton()]) {
                    if (node && node.parentNode !== host) host.appendChild(node);
                }
                // Áp lại trạng thái ẩn phụ đề gốc theo host mới (VIDEO fullscreen thì không ẩn).
                youtubeSubtitles.dom.setPlayerTranslating(translatingActive);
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
            translatingActive = !!active;
            // Host không vẽ được (fullscreen thẻ <video>): bật class ẩn sẽ làm mất cả phụ đề gốc
            // lẫn bản dịch, nên chỉ ẩn khi khung nằm trong cây fullscreen vẽ được.
            const effective = translatingActive && isOverlayHostRenderable();
            const player = document.querySelector(SELECTORS.player);
            if (player) {
                player.classList.toggle('yt-translating', effective);
            }
            document.documentElement.classList.toggle('ext-yt-translating', effective);
            document.body?.classList.toggle('ext-yt-translating', effective);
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
                @media (pointer: coarse) {
                    #yt-bilingual-subtitles {
                        backdrop-filter: none !important;
                        -webkit-backdrop-filter: none !important;
                    }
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
        // Gỡ style đã tiêm + biến CSS trên <html>: destroy/config-off không để lại lớp ẩn phụ đề cũ.
        removeStyles() {
            document.getElementById('gesture-youtube-subtitles-style')?.remove();
            appliedVarsKey = '';
            const rootStyle = document.documentElement?.style;
            if (typeof rootStyle?.removeProperty === 'function') {
                for (const name of ['--ext-yt-font-size', '--ext-yt-translated-font-size', '--ext-yt-original-color', '--ext-yt-translated-color']) {
                    try {
                        rootStyle.removeProperty(name);
                    } catch {
                        /* ignore */
                    }
                }
            }
        },
        applySettingsStyles(settings, options) {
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
            if (!options?.skipReposition) {
                youtubeSubtitles.dom.repositionContainer(settings);
            }
        },
