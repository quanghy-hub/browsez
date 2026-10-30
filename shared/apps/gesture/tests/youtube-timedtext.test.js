// Behaviour tests for the full-transcript source: the timedtext URL the YouTube player itself requested
// (it carries the `pot` token) is captured from resource timing and re-fetched as json3; prefetch then
// translates whole upcoming cues. Real modules in a vm sandbox with fake Performance API and fetch.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const createSandbox = ({ bufferedEntries = [], fetchImpl } = {}) => {
    const observers = [];
    const fetched = [];
    class FakePerformanceObserver {
        constructor(callback) {
            this.callback = callback;
            observers.push(this);
        }
        observe(options) {
            this.options = options;
        }
        disconnect() {
            this.disconnected = true;
        }
    }
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        URL,
        URLSearchParams,
        setTimeout,
        location: { href: 'https://www.youtube.com/watch?v=abc' },
        performance: { getEntriesByType: (type) => (type === 'resource' ? bufferedEntries : []) },
        PerformanceObserver: FakePerformanceObserver,
        fetch: (url, options) => {
            fetched.push({ url, options });
            return (fetchImpl || (() => Promise.resolve({ ok: true, json: async () => ({ events: [] }) })))(url, options);
        },
        GestureExtension: { shared: { domUtils: { queryAllDeep: () => [] } } },
        document: { querySelectorAll: () => [] }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    for (const file of [
        'content/youtube-subtitles/constants.js',
        'content/youtube-subtitles/caption-source.js',
        'content/youtube-subtitles/timedtext-source.js',
        'content/youtube-subtitles/prefetch.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
    }
    const emit = (...names) => observers.forEach((observer) => observer.callback({ getEntries: () => names.map((name) => ({ name })) }));
    return { sandbox, ns: sandbox.GestureExtension.youtubeSubtitles, fetched, emit, observers };
};

const PLAYER_URL = 'https://www.youtube.com/api/timedtext?v=abc&lang=en&fmt=srv3&pot=TOKEN123&caps=asr';
const json3 = (events) => ({ ok: true, json: async () => ({ events }) });
const flush = async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

module.exports = async ({ runTest, assert }) => {
    await runTest('youtubeSubtitles timedtext: bắt URL timedtext player đã gọi (cả buffer lẫn observer), đổi track thì thay', () => {
        const { ns, emit, observers } = createSandbox({
            bufferedEntries: [{ name: 'https://www.youtube.com/s/player.js' }, { name: PLAYER_URL }]
        });
        const seen = [];
        ns.timedtextSource.onCaptureChange((videoId, track) => seen.push(`${videoId}:${track.lang}:${track.tlang}`));
        ns.timedtextSource.startCapture();
        ns.timedtextSource.startCapture();
        assert.equal(observers.length, 1, 'idempotent');
        assert.equal(observers[0].options.buffered, true);
        assert.equal(ns.timedtextSource.getCapturedTrack('abc').url, PLAYER_URL);
        assert.deepEqual(seen, ['abc:en:']);

        emit(PLAYER_URL);
        assert.equal(seen.length, 1, 'the same URL is not reported twice');
        emit(`${PLAYER_URL}&tlang=vi`);
        assert.deepEqual(seen, ['abc:en:', 'abc:en:vi'], 'switching the CC track is a new capture');
        ns.timedtextSource.stopCapture();
        assert.equal(observers[0].disconnected, true);
    });

    await runTest('youtubeSubtitles timedtext: tải lại đúng URL của player dưới dạng json3 (credentials include)', async () => {
        const env = createSandbox({
            bufferedEntries: [{ name: PLAYER_URL }],
            fetchImpl: () =>
                Promise.resolve(
                    json3([
                        { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello there' }] },
                        { tStartMs: 2500, dDurationMs: 10, segs: [{ utf8: '\n' }] },
                        { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: 'General ' }, { utf8: 'Kenobi' }] }
                    ])
                )
        });
        const { ns, fetched } = env;
        ns.timedtextSource.startCapture();
        const cues = await ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(fetched.length, 1);
        const url = new URL(fetched[0].url);
        assert.equal(url.searchParams.get('fmt'), 'json3');
        assert.equal(url.searchParams.get('pot'), 'TOKEN123', 'the player token is kept');
        assert.equal(fetched[0].options.credentials, 'include');
        assert.deepEqual(
            cues.map((cue) => cue.text),
            ['Hello there', 'General Kenobi'],
            'newline-only ASR append events are dropped'
        );
        assert.equal(ns.timedtextSource.hasCues('abc'), true);
        await ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(fetched.length, 1, 'cached');
    });

    await runTest(
        'youtubeSubtitles timedtext: chưa bắt được URL thì không fetch; không còn đọc baseUrl từ ytInitialPlayerResponse',
        async () => {
            const { ns, sandbox, fetched } = createSandbox();
            // The page-world global is invisible to content scripts in real browsers, and its baseUrl lacks
            // the token anyway (empty body); it must never be used.
            sandbox.ytInitialPlayerResponse = {
                captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: '/api/timedtext?v=abc&lang=en' }] } }
            };
            ns.timedtextSource.startCapture();
            assert.deepEqual([...(await ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' }))], []);
            assert.equal(fetched.length, 0);
        }
    );

    await runTest(
        'youtubeSubtitles timedtext: track đang hiện đã bằng ngôn ngữ đích (audio lồng tiếng) thì lấy track gốc tiếng Anh',
        async () => {
            const dubbedUrl = 'https://www.youtube.com/api/timedtext?v=abc&lang=vi&fmt=srv3&pot=TOKEN123&caps=asr&signature=SIG';
            const events = (text) => [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: text }] }];
            const serve = (url) => {
                const params = new URL(url).searchParams;
                const key = `${params.get('lang')}|${params.get('kind') || ''}`;
                const table = { 'vi|': 'Xin chào các bạn', 'en|': 'Hello everyone', 'en|asr': 'hello everyone asr' };
                return Promise.resolve(json3(table[key] ? events(table[key]) : []));
            };
            const run = async ({ avoid, fetchImpl = serve, url = dubbedUrl }) => {
                const env = createSandbox({ bufferedEntries: [{ name: url }], fetchImpl });
                env.ns.timedtextSource.setAvoidLanguage(avoid);
                env.ns.timedtextSource.startCapture();
                const cues = await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
                return { env, cues: cues.map((cue) => cue.text), lang: env.ns.timedtextSource.getTrackLanguage('abc') };
            };

            const swapped = await run({ avoid: 'vi' });
            assert.deepEqual(swapped.cues, ['Hello everyone'], 'dùng track gốc tiếng Anh thay vì track Việt');
            assert.equal(swapped.lang, 'en', 'nguồn dịch là tiếng Anh');
            const first = new URL(swapped.env.fetched[0].url).searchParams;
            assert.equal(first.get('lang'), 'en');
            assert.equal(first.get('pot'), 'TOKEN123', 'giữ nguyên token của player');
            assert.equal(first.get('kind'), null);

            const asrOnly = await run({
                avoid: 'vi',
                fetchImpl: (url) => serve(url.replace('lang=en&', 'lang=zz&').replace(/lang=en$/, 'lang=zz'))
            });
            assert.deepEqual(asrOnly.cues, ['Xin chào các bạn'], 'không có track gốc nào thì giữ track đang hiện');
            assert.equal(asrOnly.lang, 'vi');

            const onlyAsr = await run({
                avoid: 'vi',
                fetchImpl: (url) =>
                    serve(url).then((r) =>
                        new URL(url).searchParams.get('lang') === 'en' && !new URL(url).searchParams.get('kind') ? json3([]) : r
                    )
            });
            assert.deepEqual(onlyAsr.cues, ['hello everyone asr'], 'track tiếng Anh thủ công trống thì thử track tự động');

            const noAvoid = await run({ avoid: '' });
            assert.deepEqual(noAvoid.cues, ['Xin chào các bạn'], 'không bật tránh ngôn ngữ thì giữ nguyên hành vi cũ');
            const otherLang = await run({ avoid: 'vi', url: dubbedUrl.replace('lang=vi', 'lang=en') });
            assert.deepEqual(otherLang.cues, ['Hello everyone'], 'track đang hiện không phải ngôn ngữ đích thì không đổi track');
            assert.equal(otherLang.env.fetched.length, 1);
        }
    );

    await runTest('youtubeSubtitles timedtext: đổi ngôn ngữ đích thì xoá cache transcript để chọn lại track', () => {
        const { ns } = createSandbox();
        ns.timedtextSource.setCuesForVideo('v1', [{ startTime: 1, endTime: 2, text: 'xin chào' }]);
        ns.timedtextSource.setAvoidLanguage('vi');
        assert.equal(ns.timedtextSource.hasCues('v1'), false);
        ns.timedtextSource.setCuesForVideo('v1', [{ startTime: 1, endTime: 2, text: 'xin chào' }]);
        ns.timedtextSource.setAvoidLanguage('vi-VN');
        assert.equal(ns.timedtextSource.hasCues('v1'), true, 'cùng ngôn ngữ thì giữ cache');
    });

    await runTest(
        'youtubeSubtitles prefetch: chỉ đọc (không hiện khung) thì dịch trước cả cue đang phát, có khung thì chừa vùng 4 giây',
        async () => {
            const run = async (display) => {
                const { ns } = createSandbox();
                ns.timedtextSource.setCuesForVideo('abc', [
                    { startTime: 100, endTime: 103, text: 'current cue is playing now' },
                    { startTime: 110, endTime: 113, text: 'next cue after a while' }
                ]);
                const created = [];
                const translator = {
                    hasCached: () => false,
                    async translateCaption(key) {
                        created.push(key);
                        return { text: 'ok', error: '' };
                    }
                };
                const state = { enabled: true, video: { currentTime: 100, dataset: { videoId: 'abc' }, textTracks: [] } };
                if (display !== undefined) state.display = display;
                ns.createPrefetcher({ state, settings: () => ({}), translator }).pump({ force: true });
                await flush();
                return created;
            };
            assert.deepEqual([...(await run(false))], ['current cue is playing now', 'next cue after a while']);
            assert.deepEqual([...(await run(true))], ['next cue after a while']);
            assert.deepEqual([...(await run(undefined))], ['next cue after a while'], 'không đặt display thì giữ hành vi cũ');
        }
    );

    await runTest('youtubeSubtitles timedtext: getCueAt chọn đúng cue, cue chồng nhau lấy dòng mới nhất', () => {
        const { ns } = createSandbox();
        ns.timedtextSource.setCuesForVideo('v1', [
            { startTime: 1, endTime: 4, text: 'first line' },
            { startTime: 3, endTime: 6, text: 'second line' },
            { startTime: 8, endTime: 8, text: 'zero duration' },
            { startTime: 10, endTime: 12, text: 'last line' }
        ]);
        assert.equal(ns.timedtextSource.getCueAt('v1', 2).text, 'first line');
        assert.equal(ns.timedtextSource.getCueAt('v1', 3.5).text, 'second line', 'overlapping ASR lines: newest wins');
        assert.equal(ns.timedtextSource.getCueAt('v1', 7), null);
        assert.equal(ns.timedtextSource.getCueAt('v1', 9).text, 'zero duration', 'lasts until the next cue');
        assert.equal(ns.timedtextSource.getCueAt('v1', 11).text, 'last line');
    });

    await runTest('youtubeSubtitles prefetch: có transcript thì dịch trước nguyên cue trong cửa sổ sắp phát', async () => {
        const { ns } = createSandbox();
        ns.timedtextSource.setCuesForVideo('abc', [
            { startTime: 20, endTime: 22, text: 'too close to prefetch' },
            { startTime: 30, endTime: 33, text: 'Hi guys' },
            { startTime: 40, endTime: 43, text: 'Welcome back to my channel.' },
            { startTime: 200, endTime: 203, text: 'beyond the lookahead window' }
        ]);
        const requested = [];
        const translator = {
            hasCached: () => false,
            async translateCaption(text) {
                requested.push(text);
                return { text: 'ok', error: '' };
            }
        };
        const state = { enabled: true, video: { currentTime: 18, textTracks: [] } };
        ns.createPrefetcher({ state, settings: () => ({ targetLang: 'vi' }), translator }).pump({ force: true });
        await flush();
        assert.deepEqual(requested, ['Hi guys', 'Welcome back to my channel.'], 'whole cues, exactly as they will be displayed');
    });
};
