// Timedtext và prefetch phụ đề: parse json3, lấy ngôn ngữ track, và dịch trước đúng
// chunk mà đường render sẽ cần (tôn trọng cache và chế độ offline).
const { sandbox, toMainContext } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const { timedtextSource } = sandbox.GestureExtension.youtubeSubtitles;

    await runTest('youtubeSubtitles timedtext: getTrackLanguage lấy ngôn ngữ chữ của track (tlang nếu là track dịch tự động)', () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        ns.timedtextSource.clearCache();
        ns.timedtextSource.setCuesForVideo('vid-lang-1', [{ startTime: 1, endTime: 2, text: 'xin chào' }], { trackKey: 'vi|asr|' });
        ns.timedtextSource.setCuesForVideo('vid-lang-2', [{ startTime: 1, endTime: 2, text: 'hello' }], { trackKey: 'en||vi' });
        assert.equal(ns.timedtextSource.getTrackLanguage('vid-lang-1'), 'vi');
        assert.equal(ns.timedtextSource.getTrackLanguage('vid-lang-2'), 'vi', 'track dịch tự động hiển thị bằng tlang');
        assert.equal(ns.timedtextSource.getTrackLanguage('unknown'), '');
    });

    runTest('youtubeSubtitles timedtext: parse json3 và truy xuất cues theo window', () => {
        timedtextSource.clearCache();
        const cues = timedtextSource.parseTimedTextEvents({
            events: [
                { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: 'Hello' }, { utf8: ' ' }, { utf8: 'world' }] },
                { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: '\n' }] },
                { tStartMs: 6000, dDurationMs: 2000, segs: [{ utf8: 'Second' }, { utf8: ' cue' }] }
            ]
        });
        assert.deepEqual(toMainContext(cues), [
            { startTime: 1, endTime: 2.5, text: 'Hello world' },
            { startTime: 6, endTime: 8, text: 'Second cue' }
        ]);

        timedtextSource.setCuesForVideo('abc123', cues);
        assert.deepEqual(toMainContext(timedtextSource.getCuesForWindow(0, 3, { videoId: 'abc123' })), [
            { startTime: 1, endTime: 2.5, text: 'Hello world' }
        ]);
    });

    await runTest('youtubeSubtitles prefetch: ưu tiên timedtext full transcript trước streaming track.cues', async () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        ns.timedtextSource.clearCache();
        ns.timedtextSource.setCuesForVideo('vid-tt', [
            { startTime: 70, endTime: 74, text: 'timedtext cue one alpha beta' },
            { startTime: 90, endTime: 94, text: 'timedtext cue two gamma delta' }
        ]);
        const created = [];
        const translator = {
            hasCached: () => false,
            async translateCaption(key) {
                created.push(key);
                return { text: 'ok', error: '' };
            }
        };
        const track = {
            kind: 'captions',
            mode: 'showing',
            cues: [{ startTime: 70, text: 'streaming fallback should not be used' }]
        };
        const state = { enabled: true, video: { currentTime: 50, dataset: { videoId: 'vid-tt' }, textTracks: [track] } };
        const prefetcher = ns.createPrefetcher({ state, settings: () => ({}), translator });
        prefetcher.pump({ force: true });
        for (let i = 0; i < 12; i += 1) await Promise.resolve();
        assert.deepEqual(toMainContext(created), ['timedtext cue one alpha beta', 'timedtext cue two gamma delta']);
    });

    runTest(
        'youtubeSubtitles prefetch: model offline thì dịch cả transcript (phía trước trước, phần đã qua sau); online giữ cửa sổ 90s',
        async () => {
            const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
            ns.timedtextSource.clearCache();
            ns.timedtextSource.setCuesForVideo('vid-all', [
                { startTime: 5, endTime: 8, text: 'early cue before playhead' },
                { startTime: 120, endTime: 124, text: 'cue after playhead' },
                { startTime: 4000, endTime: 4004, text: 'cue far away near the end' }
            ]);
            const run = async (offline) => {
                const created = [];
                const translator = {
                    hasCached: () => false,
                    isOffline: () => offline,
                    async translateCaption(key) {
                        created.push(key);
                        return { text: 'ok', error: '' };
                    }
                };
                const state = { enabled: true, video: { currentTime: 100, dataset: { videoId: 'vid-all' }, textTracks: [] } };
                ns.createPrefetcher({ state, settings: () => ({}), translator }).pump({ force: true });
                for (let i = 0; i < 20; i += 1) await Promise.resolve();
                return toMainContext(created);
            };
            assert.deepEqual(await run(true), ['cue after playhead', 'cue far away near the end', 'early cue before playhead']);
            assert.deepEqual(await run(false), ['cue after playhead']);
        }
    );

    await runTest('youtubeSubtitles prefetch: khoá prefetch khớp đúng chunk hiển thị thật (rolling ASR), tôn trọng cache', async () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        const created = [];
        const cachedKeys = new Set();
        const translator = {
            hasCached: (key) => cachedKeys.has(String(key)),
            async translateCaption(key) {
                created.push(key);
                cachedKeys.add(key);
                return { text: 'DỊCH:' + key, error: '' };
            }
        };
        const flushMicrotasks = async () => {
            for (let i = 0; i < 12; i += 1) {
                await Promise.resolve();
            }
        };

        // Auto caption rolling: text nối dài dần qua từng cue (đúng kiểu ASR).
        const words = Array.from({ length: 24 }, (_, index) => `w${index + 1}`);
        const cues = [];
        for (let n = 5; n <= words.length; n += 1) {
            cues.push({ startTime: 60 + n, text: words.slice(0, n).join(' ') });
        }
        cues.push({ startTime: 1000, text: 'quá xa ngoài lookahead nên bỏ' });
        cues.push({ startTime: 70, text: '' });

        // Kỳ vọng = chunk mà ĐƯỜNG RENDER thật sẽ yêu cầu: chạy
        // getDisplayCaptionText trên đúng chuỗi cue sắp phát theo thứ tự.
        const ordered = cues
            .filter((cue) => cue.text && cue.startTime >= 54 && cue.startTime <= 140)
            .sort((a, b) => a.startTime - b.startTime);
        const expected = [];
        const renderState = { consumedWordCount: 0 };
        let prevSource = '';
        for (const cue of ordered) {
            const chunk = ns.captionSource.getDisplayCaptionText(cue.text, prevSource, renderState);
            prevSource = cue.text;
            if (chunk && !expected.includes(chunk)) expected.push(chunk);
        }

        const track = { kind: 'captions', mode: 'showing', cues };
        const state = { enabled: true, video: { currentTime: 50, textTracks: [track] }, captionTrack: track };
        const prefetcher = ns.createPrefetcher({
            state,
            settings: () => ({ targetLang: 'vi' }),
            translator
        });

        prefetcher.pump({ force: true });
        await flushMicrotasks();

        // Điều kiện sống còn: key prefetch PHẢI khớp chunk hiển thị, nếu không
        // cache dịch/audio trượt lúc render → phụ đề vẫn trễ (lỗi cũ: cửa sổ 18 từ).
        assert.ok(expected.length >= 3, 'kịch bản phải sinh nhiều chunk');
        assert.deepEqual(created, expected);

        // Key đã cache: pump lần nữa không request thêm.
        const before = created.length;
        prefetcher.pump({ force: true });
        await flushMicrotasks();
        assert.equal(created.length, before);
    });

    await runTest('youtubeSubtitles prefetch: hoãn khởi request mới khi bản dịch live đang chờ', async () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        const created = [];
        const translator = {
            hasCached: () => false,
            async translateCaption(key) {
                created.push(key);
                return { text: 'ok', error: '' };
            }
        };
        const track = {
            kind: 'captions',
            mode: 'showing',
            cues: [
                { startTime: 70, text: 'future cue one alpha beta' },
                { startTime: 90, text: 'future cue two gamma delta' }
            ]
        };
        let defer = true;
        const state = { enabled: true, video: { currentTime: 50, textTracks: [track] }, captionTrack: track };
        const prefetcher = ns.createPrefetcher({
            state,
            settings: () => ({ targetLang: 'vi' }),
            translator,
            shouldDefer: () => defer
        });
        const flushMicrotasks = async () => {
            for (let i = 0; i < 12; i += 1) {
                await Promise.resolve();
            }
        };

        // Đang defer: chỉ xếp hàng, không gọi translator
        prefetcher.pump({ force: true });
        await flushMicrotasks();
        assert.equal(created.length, 0);

        // Nhả defer: hàng đợi được bơm lại và chạy
        defer = false;
        prefetcher.pump({ force: true });
        await flushMicrotasks();
        assert.equal(created.length, 2);
    });
};
