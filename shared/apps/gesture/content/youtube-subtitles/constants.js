(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    youtubeSubtitles.SELECTORS = Object.freeze({
        player: '#movie_player, .html5-video-player',
        translateButton: '#gesture-youtube-subtitles-toggle',
        ttsButton: '#gesture-youtube-subtitles-tts-toggle',
        container: '#yt-bilingual-subtitles'
    });

    // Trở lại nhịp nhanh “như cũ”: chunk đầu ~5 từ, các chunk sau ~6 từ.
    // Đủ nhanh để bám sát phụ đề gốc; gom 8-10 từ trước đó làm trễ tích luỹ.
    youtubeSubtitles.EARLY_VISIBLE_CAPTION_WORDS = 5;
    youtubeSubtitles.MIN_VISIBLE_CAPTION_WORDS = 6;
    youtubeSubtitles.MAX_VISIBLE_CAPTION_WORDS = 18;
    // Từ còn lại chưa đủ ngưỡng (câu ngắn không dấu câu, đuôi câu ASR, phần sau 18 từ) được hiện
    // nếu caption đứng yên quá khoảng này — không từ nào bị bỏ.
    youtubeSubtitles.CAPTION_FLUSH_MS = 700;
    // Độ trễ gom mutation của player trước khi render lại phụ đề — giảm storm
    // sự kiện khi YouTube thay đổi DOM liên tục (buffering, hover, tua).
    youtubeSubtitles.CAPTION_MUTATION_DEBOUNCE_MS = 100;
    // Dung sai độ lệch giữa thời gian video và đồng hồ thực để phát hiện tua
    // (được theo dõi liên tục mỗi lần render; chỉ tính khi video đang phát).
    youtubeSubtitles.SEEK_DRIFT_TOLERANCE_SECONDS = 1;
    // Khoảng thời gian giữ nguyên phụ đề cuối khi nguồn caption trống thoáng qua
    // (chuyển cue, ASR re-time) trước khi xoá container + reset chunking state.
    youtubeSubtitles.CAPTION_EMPTY_GRACE_MS = 3000;
    // Dịch trước (prefetch) các cue sắp phát: quét track trong cửa sổ nhìn
    // trước này và dịch ngầm với số request song song giới hạn để khử độ trễ
    // mạng khỏi đường hiển thị.
    youtubeSubtitles.PREFETCH_LOOKAHEAD_SECONDS = 90;
    // Chỉ dịch trước cue bắt đầu sau khoảng lead này, tách khỏi vùng cue đang
    // phát/sắp active (ASR tự viết lại text liên tục → prefetch snapshot đó
    // vừa phí request vừa dọa rate-limit provider).
    youtubeSubtitles.PREFETCH_MIN_LEAD_SECONDS = 4;
    youtubeSubtitles.PREFETCH_MAX_CONCURRENT = 2;
    youtubeSubtitles.PREFETCH_SCAN_INTERVAL_MS = 800;
    // Sau khi một key prefetch thất bại, chờ khoảng này mới thử lại để không
    // dập provider khi có lỗi tạm thời.
    youtubeSubtitles.PREFETCH_FAIL_COOLDOWN_MS = 8000;
    // Ngân sách chờ kết quả dịch offline mỗi câu: quá hạn → fallback online.
    youtubeSubtitles.OFFLINE_TRANSLATE_FAST_BUDGET_MS = 1200;
    // Trần chờ kết quả dịch trên đường hiển thị: request bị treo (provider
    // chậm/bị chặn) không được phép đóng băng phụ đề vĩnh viễn.
    youtubeSubtitles.LIVE_TRANSLATE_TIMEOUT_MS = 15000;
    // Đọc phụ đề (TTS giọng hệ thống): nhịp kiểm tra vị trí phát, thời gian cho phép vào cue muộn mà vẫn đọc,
    // trần tốc độ nói khi câu dịch dài hơn khung thời gian, và tốc độ nói của giọng ở rate 1 (ký tự/giây, đo trên giọng Linh
    // của macOS: ~12) dùng trước khi có số liệu đo thật.
    youtubeSubtitles.TTS_TICK_MS = 120;
    youtubeSubtitles.TTS_START_GRACE_SECONDS = 0.7;
    youtubeSubtitles.TTS_MAX_RATE = 2.5;
    youtubeSubtitles.TTS_DEFAULT_CHARS_PER_SECOND = 12;
    youtubeSubtitles.TTS_START_TIMEOUT_MS = 4000;
    youtubeSubtitles.isWatchPage = () => {
        try {
            const url = new URL(window.location.href);
            const host = url.hostname;
            const isYoutubeHost =
                host === 'youtube.com' ||
                host.endsWith('.youtube.com') ||
                host === 'youtube-nocookie.com' ||
                host.endsWith('.youtube-nocookie.com');
            return isYoutubeHost && url.pathname === '/watch' && !!url.searchParams.get('v');
        } catch {
            return false;
        }
    };
})();
