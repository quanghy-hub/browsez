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
