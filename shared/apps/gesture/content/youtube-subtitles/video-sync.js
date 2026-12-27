(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    youtubeSubtitles.createVideoSync = (deps) => {
        const { state, renderCurrentCaption, onSeekReset, onVideoEvent } = deps;

        const createCaptionObserver = (onChange) => {
            let mutationObserver = null;
            let target = null;
            let observedRoots = [];
            let debounceTimer = 0;
            let maxWaitTimer = 0;
            let pollTimer = 0;
            const PLAYER_POLL_MS = 300;
            const PLAYER_CONNECTED_POLL_MS = 1500;
            const OBSERVE_OPTIONS = {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['aria-pressed', 'class'],
                characterData: true
            };
            const flushOnChange = () => {
                window.clearTimeout(debounceTimer);
                window.clearTimeout(maxWaitTimer);
                debounceTimer = 0;
                maxWaitTimer = 0;
                onChange();
            };
            // Gom nhiều mutation phát trong một nhịp trước khi render lại,
            // tránh pipeline dịch chạy hàng chục lần/giây khi player tự mutation.
            // Debounce thuần bị đói vô hạn khi mutation đến liên tục <100ms một nhịp:
            // thêm maxWait (kể từ mutation đầu tiên chưa flush) để onChange vẫn bắn
            // đều, rồi đợt mutation tiếp theo mở cửa sổ mới.
            const scheduleOnChange = () => {
                const delay = youtubeSubtitles.CAPTION_MUTATION_DEBOUNCE_MS || 100;
                window.clearTimeout(debounceTimer);
                debounceTimer = window.setTimeout(flushOnChange, delay);
                if (!maxWaitTimer) {
                    maxWaitTimer = window.setTimeout(flushOnChange, delay);
                }
            };
            // Chỉ quan sát cây caption + nút CC (thay đổi chữ/class ở đó mới cần render); quan sát
            // toàn bộ player khiến time-display/hover mutation cũng kích render ~10 lần/giây.
            // Thêm quan sát nông (childList trực tiếp) trên player để phát hiện caption container
            // mới được gắn/thay thế, rồi poll gắn lại đúng root đó.
            const CAPTION_ROOTS_SELECTOR = '.caption-window, .ytp-caption-window-container, .captions-text, .ytp-subtitles-button';
            const collectCaptionRoots = (player) => {
                if (!player) return [];
                try {
                    return [...(player.querySelectorAll?.(CAPTION_ROOTS_SELECTOR) || [])];
                } catch {
                    return [];
                }
            };
            const bindToCurrentPlayer = () => {
                const player = document.querySelector('#movie_player, .html5-video-player');
                const roots = collectCaptionRoots(player);
                const sameRoots = roots.length === observedRoots.length && roots.every((root, index) => root === observedRoots[index]);
                if (player === target && sameRoots) {
                    return;
                }
                mutationObserver?.disconnect();
                target = player;
                observedRoots = roots;
                if (target) {
                    mutationObserver = mutationObserver || new MutationObserver(scheduleOnChange);
                    for (const root of roots) mutationObserver.observe(root, OBSERVE_OPTIONS);
                    mutationObserver.observe(target, { childList: true });
                }
            };
            const schedulePoll = () => {
                stopPolling();
                if (!mutationObserver) return;
                const delay = target?.isConnected ? PLAYER_CONNECTED_POLL_MS : PLAYER_POLL_MS;
                pollTimer = window.setTimeout(() => {
                    pollTimer = 0;
                    bindToCurrentPlayer();
                    schedulePoll();
                }, delay);
            };
            const stopPolling = () => {
                window.clearTimeout(pollTimer);
                pollTimer = 0;
            };
            return {
                start() {
                    if (mutationObserver || pollTimer) {
                        return;
                    }
                    mutationObserver = new MutationObserver(scheduleOnChange);
                    // Chỉ observe khi player thật sự tồn tại (không fallback cả
                    // document.body); chưa có thì poll nhẹ chờ player xuất hiện,
                    // và giãn nhịp poll khi player đã gắn để giảm chi phí CPU.
                    bindToCurrentPlayer();
                    schedulePoll();
                },
                stop() {
                    stopPolling();
                    mutationObserver?.disconnect();
                    mutationObserver = null;
                    target = null;
                    observedRoots = [];
                    window.clearTimeout(debounceTimer);
                    window.clearTimeout(maxWaitTimer);
                    debounceTimer = 0;
                    maxWaitTimer = 0;
                }
            };
        };

        const bindVideoSync = (video) => {
            if (!video) {
                return;
            }
            const isSameVideo = state.video === video && state.videoSyncHandler;
            if (isSameVideo) {
                return;
            }
            if (state.video && state.videoSyncHandler) {
                state.video.removeEventListener('timeupdate', state.videoSyncHandler);
                state.video.removeEventListener('seeked', state.videoSyncHandler);
                state.video.removeEventListener('loadedmetadata', state.videoSyncHandler);
            }
            state.detachTrackListener?.();
            state.detachTrackListener = null;
            state.video = video;
            // `seeked`/`loadedmetadata` báo hiệu vị trí phát nhảy đột ngột: cần
            // reset caption state + vô hiệu hóa bản dịch đang bay trước khi render,
            // nếu không phụ đề sẽ đứng yên ở text cũ (dedupe source trùng) hoặc
            // bị kết quả stale của vị trí trước ghi đè.
            state.videoSyncHandler = (event) => {
                if (!state.enabled) {
                    return;
                }
                if ((event?.type === 'seeked' || event?.type === 'loadedmetadata') && onSeekReset) {
                    onSeekReset();
                }
                // Mọi sự kiện phát đều là cơ hội bơm prefetch (có throttle nội bộ).
                // Lỗi prefetch KHÔNG được phép chặn đường render phụ đề.
                try {
                    onVideoEvent?.(event);
                } catch {
                    // Bỏ qua — render bên dưới vẫn phải chạy.
                }
                renderCurrentCaption().catch(() => {});
            };
            video.addEventListener('timeupdate', state.videoSyncHandler);
            video.addEventListener('seeked', state.videoSyncHandler);
            video.addEventListener('loadedmetadata', state.videoSyncHandler);
            // Chỉ coi là đã bind khi gắn track listener thành công: nếu hàm này
            // vắng mặt thì bỏ qua (optional), nếu ném lỗi thì rollback toàn bộ
            // để lần bind sau không bị isSameVideo guard chặn nửa chừng.
            try {
                state.detachTrackListener =
                    youtubeSubtitles.captionSource?.bindTrackCueChange?.(video, state.videoSyncHandler) || null;
            } catch {
                video.removeEventListener('timeupdate', state.videoSyncHandler);
                video.removeEventListener('seeked', state.videoSyncHandler);
                video.removeEventListener('loadedmetadata', state.videoSyncHandler);
                state.detachTrackListener = null;
                if (state.video === video) {
                    state.video = null;
                    state.videoSyncHandler = null;
                }
            }
        };

        return {
            createCaptionObserver,
            bindVideoSync
        };
    };
})();
