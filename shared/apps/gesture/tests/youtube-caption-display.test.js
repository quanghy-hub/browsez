// Đọc và gom cụm phụ đề YouTube để hiển thị/dịch: không tự bật CC, không đổi mode track,
// và xử lý auto caption rolling.
const { sandbox } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const { captionSource } = sandbox.globalThis.GestureExtension.youtubeSubtitles;

    runTest('captionSource: không tự chọn track phụ đề khi YouTube chưa bật CC', () => {
        const disabledTrack = {
            kind: 'captions',
            mode: 'disabled',
            language: 'en',
            activeCues: [{ text: 'Hello world' }],
            cues: []
        };
        const video = { currentTime: 1, textTracks: [disabledTrack] };

        assert.equal(captionSource.getActiveCaptionTrack(video), null);
        assert.equal(captionSource.extractCaptionText(video, null), '');
        assert.equal(disabledTrack.mode, 'disabled');
    });

    runTest('captionSource: đọc cue từ track đang showing mà KHÔNG đổi mode của track', () => {
        const showingTrack = {
            kind: 'subtitles',
            mode: 'showing',
            language: 'en',
            activeCues: [{ text: 'Hello   world' }],
            cues: []
        };
        const video = { currentTime: 1, textTracks: [showingTrack] };

        // Luồng cue phải giữ nguyên nhịp YouTube: chỉ ĐỌC track, không đụng mode
        const activeTrack = captionSource.getActiveCaptionTrack(video);
        assert.equal(activeTrack, showingTrack);
        assert.equal(showingTrack.mode, 'showing');
        assert.equal(captionSource.extractCaptionText(video, showingTrack), 'Hello world');
    });

    runTest('captionSource: gom cụm từ dịch phụ đề dài hơn và xử lý dấu câu', () => {
        const state = { consumedWordCount: 0 };
        // Single word or short fragments (< 5 words) without punctuation should return empty
        assert.equal(captionSource.getDisplayCaptionText('Hello', '', state), '');
        assert.equal(captionSource.getDisplayCaptionText('Today we are going', 'Today we are', state), '');

        // Short sentence WITH punctuation should return immediately
        assert.equal(captionSource.getDisplayCaptionText('Yes.', '', state), 'Yes.');

        // Reaching full word threshold should return full chunk
        state.consumedWordCount = 0;
        const fullSource = 'Today we are going to explore how to build modern Chrome extensions step by step';
        const t2 = captionSource.getDisplayCaptionText(fullSource, 'Today we are going', state);
        assert.equal(t2, fullSource);
        assert.equal(state.consumedWordCount, 15);
    });

    runTest('captionSource: auto caption viết lại hoa/dấu câu không làm dịch lại câu đã đọc', () => {
        const state = { consumedWordCount: 0 };
        const first = 'so i was thinking about the way that people learn';
        assert.equal(captionSource.getDisplayCaptionText(first, '', state), first);
        assert.equal(state.consumedWordCount, 10);

        // YouTube bổ sung hoa/thường + dấu câu vào phần đã đọc rồi nối tiếp từ
        // mới: phải nhận diện là rolling và CHỈ trả về phần từ mới (không lặp).
        const revised = 'So, I was thinking about the way that people learn new languages every single day without even noticing it';
        const chunk = captionSource.getDisplayCaptionText(revised, first, state);
        assert.equal(chunk, 'new languages every single day without even noticing it');
        assert.equal(state.consumedWordCount, 19);

        // Cue/mệnh đề hoàn toàn mới (khác nhau ở giữa câu) → reset, đọc lại từ đầu.
        const fresh = 'Today we are going to explore how memory actually works';
        assert.equal(captionSource.getDisplayCaptionText(fresh, revised, state), fresh);
        assert.equal(state.consumedWordCount, 10);
    });
};
