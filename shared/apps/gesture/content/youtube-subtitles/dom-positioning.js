(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});
    // Bundle phụ đề nạp trước bundle chính trong manifest nên shared/* chưa sẵn sàng lúc load:
    // mọi truy cập floatingCore phải trì hoãn tới lúc dùng thật.
    const floating = {
        get icons() {
            return ext.shared.floatingCore.icons;
        },
        createPositionStorage: (...args) => ext.shared.floatingCore.createPositionStorage(...args),
        createActionButton: (...args) => ext.shared.floatingCore.createActionButton(...args),
        clampFixedPosition: (...args) => ext.shared.floatingCore.clampFixedPosition(...args),
        bindDragBehavior: (...args) => ext.shared.floatingCore.bindDragBehavior(...args),
        stopFloatingEvent: (...args) => ext.shared.floatingCore.stopFloatingEvent(...args),
        ensureSharedActionButtonStyles: (...args) => ext.shared.floatingCore.ensureSharedActionButtonStyles(...args)
    };
    const { SELECTORS } = youtubeSubtitles;
    const ICONS = {
        get translate() {
            return floating.icons.translate;
        },
        get translateActive() {
            return floating.icons.translateActive;
        }
    };

    const getToggleButton = () => document.querySelector(SELECTORS.translateButton);
    const getDefaultTogglePosition = () => ({
        left: Math.max(12, window.innerWidth - 66),
        top: Math.max(12, window.innerHeight - 158)
    });
    const createLazyPositionStorage = (storageKey, getDefaultPosition) => {
        let realStorage = null;
        const ensureStorage = () => (realStorage ??= floating.createPositionStorage(storageKey, getDefaultPosition()));
        return {
            load: () => ensureStorage().load(),
            save: (left, top) => ensureStorage().save(left, top)
        };
    };
    const togglePosStorage = createLazyPositionStorage('gesture_youtube_subtitles_toggle_pos_v1', getDefaultTogglePosition);
    // Nút đọc phụ đề nổi riêng (đọc được bật/tắt độc lập với hiện chữ dịch): mặc định nằm ngay trên nút dịch.
    const getDefaultTtsTogglePosition = () => ({
        left: Math.max(12, window.innerWidth - 66),
        top: Math.max(12, window.innerHeight - 214)
    });
    const ttsPosStorage = createLazyPositionStorage('gesture_youtube_subtitles_tts_pos_v1', getDefaultTtsTogglePosition);
    const getFloatingTtsButton = () => document.querySelector(SELECTORS.ttsButton);

    // Khi xem fullscreen, chỉ cây con của phần tử fullscreen được vẽ: khung phụ đề phải nằm trong đó,
    // nếu không người xem mất cả phụ đề gốc (đang bị ẩn) lẫn bản dịch. Kể cả fullscreen của chính
    // thẻ <video>: gắn vào phần tử fullscreen đó thay vì <body> (body không được vẽ khi fullscreen).
    const getFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
    const getOverlayHost = () => {
        const fullscreenElement = getFullscreenElement();
        return fullscreenElement instanceof HTMLElement ? fullscreenElement : document.body;
    };
    // Con của <video> fullscreen không được trình duyệt vẽ, nên ở chế độ đó khung dịch không hiện
    // được: giữ nguyên phụ đề gốc thay vì ẩn nó (xem setPlayerTranslating).
    const isOverlayHostRenderable = () => {
        const fullscreenElement = getFullscreenElement();
        return !fullscreenElement || fullscreenElement.tagName !== 'VIDEO';
    };
    let translatingActive = false;

    // Chỉ ghi style khi giá trị thật sự đổi: repositionContainer chạy mỗi caption mới.
    const setContainerStyles = (container, styles) => {
        for (const [property, value] of Object.entries(styles)) {
            if (container.style[property] !== value) {
                container.style[property] = value;
            }
        }
    };

    // Chưa kéo tay (containerPinned=false): khung bám theo player, giữa ngang, trên thanh điều khiển.
    const positionOverPlayer = (container) => {
        const rect = document.querySelector(SELECTORS.player)?.getBoundingClientRect?.();
        if (!rect?.width || !rect?.height) {
            setContainerStyles(container, { left: '50%', right: 'auto', top: 'auto', bottom: '10%', transform: 'translateX(-50%)' });
            return;
        }
        const left = Math.min(Math.max(rect.left + rect.width / 2, 16), Math.max(16, window.innerWidth - 16));
        const bottom = Math.max(8, window.innerHeight - rect.bottom) + rect.height * 0.12;
        setContainerStyles(container, {
            left: `${Math.round(left)}px`,
            right: 'auto',
            top: 'auto',
            bottom: `${Math.round(bottom)}px`,
            transform: 'translateX(-50%)'
        });
    };

    const positionPinned = (container, settings) => {
        const align = settings?.containerAlignment;
        // Config thiếu/hỏng từng phần không được ném lỗi ở đây: coerce sang chuỗi, thiếu thì mặc định lành.
        const rawPosition = settings?.containerPosition;
        const position = rawPosition && typeof rawPosition === 'object' ? rawPosition : {};
        const xRaw = position.x === undefined || position.x === null || String(position.x) === '' ? '50%' : String(position.x);
        const yRaw = position.y === undefined || position.y === null || String(position.y) === '' ? '10%' : String(position.y);
        const clampPx = (raw, max) => {
            const match = /^(-?\d+(?:\.\d+)?)px$/i.exec(raw.trim());
            if (!match) return raw;
            const value = Number(match[1]);
            if (!Number.isFinite(value)) return raw;
            return `${Math.round(Math.max(0, Math.min(value, Math.max(0, max))))}px`;
        };
        const x = clampPx(xRaw, (window.innerWidth || 0) - 60);
        const y = clampPx(yRaw, (window.innerHeight || 0) - 40);
        setContainerStyles(container, {
            left: align === 'right' ? 'auto' : align === 'center' ? '50%' : x,
            right: align === 'right' ? x : 'auto',
            top: y.includes('%') ? 'auto' : y,
            bottom: y.includes('%') ? y : 'auto',
            transform: align === 'center' ? 'translateX(-50%)' : 'none'
        });
    };

    let appliedVarsKey = '';
