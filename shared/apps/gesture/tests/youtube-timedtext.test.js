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
