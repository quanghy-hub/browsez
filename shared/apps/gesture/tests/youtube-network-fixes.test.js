// Regression tests for the youtube network review findings: timedtext host whitelist,
// self-fetch suppression, stale pending loads, candidate abort on invalidation, and
// prefetch slot holding on timeout, enabled gating, explicit-zero settings, failedAt pruning.
// Harness idioms copied from youtube-timedtext.test.js (self-contained vm sandbox).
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
        clearTimeout,
        AbortController,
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
const DUBBED_URL = 'https://www.youtube.com/api/timedtext?v=abc&lang=vi&fmt=srv3&pot=TOKEN123&caps=asr&signature=SIG';
const json3 = (events) => ({ ok: true, json: async () => ({ events }) });
const flush = async () => {
    for (let i = 0; i < 16; i += 1) await Promise.resolve();
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = async ({ runTest, assert }) => {
    await runTest('network-fixes: timedtext capture chỉ nhận youtube.com/subdomain + đúng /api/timedtext', async () => {
        const evil = createSandbox({
            bufferedEntries: [
                { name: 'https://evil.example.com/api/timedtext?v=abc&lang=en&pot=X' },
                { name: 'https://www.youtube.com.evil.example.com/api/timedtext?v=abc&lang=en&pot=X' },
                { name: 'https://www.youtube.com/watch?next=/api/timedtext?v=abc&lang=en' },
                { name: 'https://www.youtube.com/api/timedtext-evil?v=abc&lang=en&pot=X' }
            ]
        });
        evil.ns.timedtextSource.startCapture();
        assert.equal(evil.ns.timedtextSource.getCapturedTrack('abc'), null, 'evil/path-trick URLs must not poison capture');
        const cues = await evil.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.deepEqual([...cues], []);
        assert.equal(evil.fetched.length, 0, 'no credentialed fetch for a rejected URL');

        const viaOptions = await evil.ns.timedtextSource.ensureCuesForVideo(null, {
            videoId: 'abc',
            url: 'https://evil.example.com/api/timedtext?v=abc&lang=en'
        });
        assert.deepEqual([...viaOptions], []);
        assert.equal(evil.fetched.length, 0, 'options.url is whitelisted too');

        const ok = createSandbox({ bufferedEntries: [{ name: PLAYER_URL.replace('www.youtube.com', 'm.youtube.com') }] });
        ok.ns.timedtextSource.startCapture();
        assert.equal(ok.ns.timedtextSource.getCapturedTrack('abc')?.lang, 'en', 'subdomain of youtube.com still accepted');
    });

    await runTest('network-fixes: fetch tự phát của requestCues không bị record lại (không xoá cache/đổi captured track)', async () => {
        const env = createSandbox({
            bufferedEntries: [{ name: PLAYER_URL }],
            fetchImpl: () => Promise.resolve(json3([{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello there' }] }]))
        });
        const { ns, fetched, emit } = env;
        const seen = [];
        ns.timedtextSource.onCaptureChange((videoId, track) => seen.push(track.url));
        ns.timedtextSource.startCapture();
        const cues = await ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(cues.length, 1);
        assert.equal(fetched.length, 1);
        // Resource timing now reports our own credentialed fetch (same URL, it is json3-forced).
        emit(fetched[0].url);
        assert.equal(ns.timedtextSource.getCapturedTrack('abc')?.url, PLAYER_URL, 'captured (player) track not overwritten');
        assert.equal(ns.timedtextSource.hasCues('abc'), true, 'pending cache not deleted by self-fetch');
        assert.deepEqual(seen, [PLAYER_URL], 'no spurious capture-change notification / reload storm');
    });

    await runTest('network-fixes: pending load cũ không trả cues của track cũ sau khi cache/track đã đổi', async () => {
        let resolveFetch;
        const env = createSandbox({
            bufferedEntries: [{ name: PLAYER_URL }],
            fetchImpl: () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                })
        });
        const { ns } = env;
        ns.timedtextSource.startCapture();
        const pending = ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        // Track switched / SPA navigated while the fetch was in flight: a newer entry replaced ours.
        ns.timedtextSource.setCuesForVideo('abc', [{ startTime: 5, endTime: 7, text: 'current track cue' }]);
        resolveFetch(json3([{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'stale track cue' }] }]));
        const cues = await pending;
        assert.deepEqual(
            cues.map((cue) => cue.text),
            ['current track cue'],
            'stale load returns current cached cues, not old-track cues'
        );
        assert.equal(ns.timedtextSource.getCachedCues('abc')[0].text, 'current track cue');

        // Cache cleared mid-flight: stale load resolves to [] and does not resurrect the entry.
        let resolveFetch2;
        const env2 = createSandbox({
            bufferedEntries: [{ name: PLAYER_URL }],
            fetchImpl: () =>
                new Promise((resolve) => {
                    resolveFetch2 = resolve;
                })
        });
        env2.ns.timedtextSource.startCapture();
        const pending2 = env2.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        env2.ns.timedtextSource.clearCache('abc');
        resolveFetch2(json3([{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'stale track cue' }] }]));
        assert.deepEqual([...(await pending2)], []);
        assert.equal(env2.ns.timedtextSource.hasCues('abc'), false);
    });

    await runTest('network-fixes: clearCache abort candidate fetch đang bay (shared abort signal)', async () => {
        const signals = [];
        const env = createSandbox({
            bufferedEntries: [{ name: DUBBED_URL }],
            fetchImpl: (url, options) => {
                signals.push(options?.signal);
                return new Promise(() => {}); // hung candidate fetch
            }
        });
        const { ns } = env;
        ns.timedtextSource.setAvoidLanguage('vi');
        ns.timedtextSource.startCapture();
        const pending = ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        pending.catch(() => {});
        await flush();
        assert.ok(signals.length >= 1 && signals[0], 'candidate fetch carries an abort signal');
        ns.timedtextSource.clearCache();
        assert.equal(signals[0].aborted, true, 'invalidation aborts the in-flight candidate fetch');
    });

    await runTest('network-fixes: prefetch timeout abort + giữ slot tới khi underlying settle (không vượt MAX_CONCURRENT)', async () => {
        const env = createSandbox();
        const { ns } = env;
        ns.PREFETCH_TRANSLATE_TIMEOUT_MS = 20;
        ns.PREFETCH_MAX_CONCURRENT = 1;
        ns.timedtextSource.setCuesForVideo('abc', [
            { startTime: 30, endTime: 33, text: 'hung cue alpha' },
            { startTime: 40, endTime: 43, text: 'second cue beta' }
        ]);
        const calls = [];
        const signals = [];
        const translator = {
            hasCached: () => false,
            // Ignores the abort signal, like the real translator (no signal seam): slot must be held.
            translateCaption(key, settings, extra) {
                calls.push(key);
                signals.push(settings?.signal || extra?.signal || null);
                return new Promise(() => {});
            }
        };
        const state = { enabled: true, video: { currentTime: 18, dataset: { videoId: 'abc' }, textTracks: [] } };
        ns.createPrefetcher({ state, settings: () => ({}), translator }).pump({ force: true });
        await flush();
        assert.deepEqual([...calls], ['hung cue alpha']);
        assert.ok(signals[0], 'an AbortSignal is passed to the translator');
        await sleep(60); // past the 20ms timeout
        assert.equal(signals[0].aborted, true, 'timeout aborts the signal');
        await flush();
        assert.deepEqual([...calls], ['hung cue alpha'], 'slot held until underlying settles: no second request past the cap');
    });

    await runTest('network-fixes: prefetch drain không khởi request mới sau khi state.enabled tắt', async () => {
        const env = createSandbox();
        const { ns } = env;
        ns.PREFETCH_MAX_CONCURRENT = 1;
        ns.timedtextSource.setCuesForVideo('abc', [
            { startTime: 30, endTime: 33, text: 'first cue alpha' },
            { startTime: 40, endTime: 43, text: 'second cue beta' }
        ]);
        const calls = [];
        const cached = new Set();
        let resolveFirst;
        const translator = {
            hasCached: (key) => cached.has(key),
            translateCaption(key) {
                calls.push(key);
                if (key === 'first cue alpha') {
                    return new Promise((resolve) => {
                        resolveFirst = (value) => {
                            cached.add(key);
                            resolve(value);
                        };
                    });
                }
                cached.add(key);
                return Promise.resolve({ text: 'ok', error: '' });
            }
        };
        const state = { enabled: true, video: { currentTime: 18, dataset: { videoId: 'abc' }, textTracks: [] } };
        const prefetcher = ns.createPrefetcher({ state, settings: () => ({}), translator });
        prefetcher.pump({ force: true });
        await flush();
        assert.deepEqual([...calls], ['first cue alpha']);
        state.enabled = false;
        resolveFirst({ text: 'ok', error: '' });
        await flush();
        assert.deepEqual([...calls], ['first cue alpha'], 'completion after disable must not drain the queue');
        state.enabled = true;
        prefetcher.pump({ force: true });
        await flush();
        assert.deepEqual([...calls], ['first cue alpha', 'second cue beta'], 're-enable rescans and prefetches again');
    });

    await runTest('network-fixes: prefetch tôn trọng explicit 0 cho lead/lookahead/concurrency (?? thay ||)', async () => {
        const run = async (setup) => {
            const env = createSandbox();
            setup(env.ns);
            env.ns.timedtextSource.setCuesForVideo('abc', [
                { startTime: 18, endTime: 21, text: 'cue at playhead' },
                { startTime: 28, endTime: 31, text: 'cue ten seconds ahead' }
            ]);
            const calls = [];
            const translator = {
                hasCached: () => false,
                async translateCaption(key) {
                    calls.push(key);
                    return { text: 'ok', error: '' };
                }
            };
            const state = { enabled: true, display: true, video: { currentTime: 18, dataset: { videoId: 'abc' }, textTracks: [] } };
            env.ns.createPrefetcher({ state, settings: () => ({}), translator }).pump({ force: true });
            await flush();
            return [...calls];
        };
        assert.deepEqual(
            await run((ns) => {
                ns.PREFETCH_MIN_LEAD_SECONDS = 0;
                ns.PREFETCH_LOOKAHEAD_SECONDS = 0;
            }),
            ['cue at playhead'],
            'lead 0 + lookahead 0: only the cue exactly at the window edge'
        );
        assert.deepEqual(
            await run((ns) => {
                ns.PREFETCH_MAX_CONCURRENT = 0;
            }),
            [],
            'concurrency 0 disables prefetch starts instead of falling back to 2'
        );
    });

    await runTest('network-fixes: failedAt bị xoá khi dịch thành công (retry không kẹt cooldown cũ)', async () => {
        const env = createSandbox();
        const { ns } = env;
        ns.PREFETCH_FAIL_COOLDOWN_MS = 8000;
        ns.timedtextSource.setCuesForVideo('abc', [{ startTime: 30, endTime: 33, text: 'flaky cue alpha' }]);
        const calls = [];
        let mode = 'fail';
        const cache = new Set();
        const translator = {
            hasCached: (key) => cache.has(key),
            async translateCaption(key) {
                calls.push(key);
                return mode === 'fail' ? { text: '', error: 'boom' } : { text: 'ok', error: '' };
            }
        };
        const state = { enabled: true, video: { currentTime: 18, dataset: { videoId: 'abc' }, textTracks: [] } };
        const prefetcher = ns.createPrefetcher({ state, settings: () => ({}), translator });
        prefetcher.pump({ force: true });
        await flush();
        assert.equal(calls.length, 1);
        mode = 'ok';
        const realNow = Date.now;
        try {
            Date.now = () => realNow() + 9000; // past cooldown: retry allowed, succeeds
            prefetcher.pump({ force: true });
            await flush();
            assert.equal(calls.length, 2, 'retry after cooldown');
            Date.now = realNow; // cooldown window would still cover the old failure if not deleted on success
            prefetcher.pump({ force: true });
            await flush();
            assert.equal(calls.length, 3, 'success deleted failedAt: immediate re-pump may retry');
        } finally {
            Date.now = realNow;
        }
    });

    await runTest('network-fixes: getCueAt cue không thời lượng giữ tới cue kế tiếp dù cách xa (effective end precompute)', () => {
        const env = createSandbox();
        const { ns } = env;
        const cues = [{ startTime: 1, endTime: 1, text: 'zero duration cue' }];
        for (let i = 1; i <= 2000; i += 1) cues.push({ startTime: 1 + i * 100, endTime: 2 + i * 100, text: `cue ${i}` });
        ns.timedtextSource.setCuesForVideo('v1', cues);
        assert.equal(ns.timedtextSource.getCueAt('v1', 50).text, 'zero duration cue');
        assert.equal(ns.timedtextSource.getCueAt('v1', 99).text, 'zero duration cue');
        assert.equal(ns.timedtextSource.getCueAt('v1', 101.5).text, 'cue 1');
        assert.equal(ns.timedtextSource.getCueAt('v1', 150), null, 'gap between cues stays empty');
    });
};
