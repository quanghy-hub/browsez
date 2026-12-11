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
