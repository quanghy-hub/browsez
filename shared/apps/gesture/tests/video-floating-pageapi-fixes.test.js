// Regression tests for the page-api review findings: wrong-media quality fallback,
// default-mute progress listener, forgeable bridge/HLS URLs, unguarded meter reset,
// never-reset guard counters, uncancellable seek confirmation, VideoJS null deref,
// throwing quality detectors, uncached frame probing and ignored attached HLS.
const { createSandbox, load, pageWindow } = require('./content-helpers.js');

const bridge = (sandbox, data) =>
    sandbox.emit('message', { source: pageWindow(sandbox), data: { source: 'fvp-page-bridge', ...data } });

const fakeTimers = () => {
    let nextId = 1;
    const timers = [];
    return {
        timers,
        setTimeout(fn, delay) {
            const id = nextId++;
            timers.push({ id, fn, delay });
            return id;
        },
        clearTimeout(id) {
            const index = timers.findIndex((entry) => entry.id === id);
            if (index >= 0) timers.splice(index, 1);
        },
        fire(delay) {
            for (const entry of [...timers].filter((entry) => entry.delay === delay)) {
                const index = timers.indexOf(entry);
                if (index >= 0) timers.splice(index, 1);
                entry.fn();
            }
        }
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('page-api fixes: quality ignores the first page video when nothing is floating', () => {
        const sources = [
            { src: 'https://cdn.victim.test/360.mp4', getAttribute: (name) => (name === 'label' ? '360p' : null) },
            { src: 'https://cdn.victim.test/720.mp4', getAttribute: (name) => (name === 'label' ? '720p' : null) }
        ];
        const unrelated = { src: sources[0].src, currentSrc: sources[0].src, currentTime: 0, paused: true, querySelectorAll: () => sources };
        let wrapped = null;
        const sandbox = createSandbox();
        sandbox.document.querySelector = (selector) =>
            selector === '#fvp-wrapper video, #fvp-wrapper audio' ? wrapped : selector === 'video, audio' ? unrelated : null;
        load(sandbox, 'content/video-floating/page-api.js');

        bridge(sandbox, { type: 'fvp-page-get-quality' });
        const result = sandbox.posted.filter((entry) => entry.message.type === 'fvp-page-quality-result').pop();
        assert.equal(result.message.detail.length, 0, 'no floating media means no quality levels from an unrelated element');

        bridge(sandbox, { type: 'fvp-page-set-quality', item: { type: 'src', value: sources[1].src, label: '720p' } });
        assert.equal(unrelated.src, sources[0].src, 'set-quality must not change an unrelated element');

        wrapped = unrelated;
        bridge(sandbox, { type: 'fvp-page-set-quality', item: { type: 'src', value: sources[1].src, label: '720p' } });
        assert.equal(unrelated.src, sources[1].src, 'the wrapped floating media still switches quality');
    });

    await runTest('page-api fixes: progress muting defaults to pass and requires the meter shape', () => {
        const sandbox = createSandbox();
        let probes = 0;
        let loadHandler = null;
        const frameWindow = {
            document: {
                querySelector(selector) {
                    if (selector === 'video, audio') probes += 1;
                    return selector === 'video, audio' ? { tagName: 'VIDEO' } : null;
                }
            }
        };
        const frame = {
            contentWindow: frameWindow,
            addEventListener(type, fn) {
                if (type === 'load') loadHandler = fn;
            }
        };
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [frame] : []);
        load(sandbox, 'content/video-floating/page-api.js');
        const seen = [];
        sandbox.addEventListener('message', (e) => seen.push(e.data && e.data.type));
        const event = (data, source) => ({
            source,
            origin: 'https://victim.test',
            data,
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        bridge(sandbox, { type: 'fvp-page-guard-mode', active: true });
        seen.length = 0;

        // Unmatched same-origin frame: pass by default instead of being muted.
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 120 }, { name: 'nested' }));
        assert.deepEqual(seen, ['PLAYER_PROGRESS'], 'an unmatched frame keeps its legitimate progress');

        // Verified player frame: meter-shaped progress is muted, and the probe is cached.
        seen.length = 0;
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 120 }, frameWindow));
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 121 }, frameWindow));
        assert.deepEqual(seen, [], 'the verified player frame is muted');
        assert.equal(probes, 1, 'the verified frame is probed once and then cached');

        // A bare currentTime is not the meter shape, even from the player frame.
        sandbox.emit('message', event({ currentTime: 122 }, frameWindow));
        assert.equal(seen.length, 1, 'a bare currentTime message passes');

        // Iframe load invalidates the cache.
        loadHandler();
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 123 }, frameWindow));
        assert.equal(probes, 2, 'iframe load drops the cached verdict');
    });

    await runTest('page-api fixes: attach-hls only accepts same-origin or the floating media URL', () => {
        const instances = [];
        class FakeHls {
            static isSupported() {
                return true;
            }
            constructor() {
                instances.push(this);
            }
            loadSource(url) {
                this.loaded = url;
            }
            attachMedia() {}
            on() {}
            destroy() {}
        }
        FakeHls.Events = { MANIFEST_PARSED: 'manifest' };
        const video = { src: 'https://cdn.test/clip.m3u8', currentSrc: 'https://cdn.test/clip.m3u8', play: () => Promise.resolve() };
        const sandbox = createSandbox({ Hls: FakeHls });
        sandbox.document.querySelector = (selector) => (selector === '#fvp-wrapper video, #fvp-wrapper audio' ? video : null);
        load(sandbox, 'content/video-floating/page-api.js');

        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://evil.test/payload.m3u8' });
        assert.equal(instances.length, 0, 'a cross-origin HLS URL that is not the media URL is rejected');
        assert.equal(video.src, 'https://cdn.test/clip.m3u8', 'the media src is untouched');

        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://victim.test/list.m3u8' });
        assert.equal(instances.length, 1, 'a same-origin HLS URL is accepted');
        assert.equal(instances[0].loaded, 'https://victim.test/list.m3u8');

        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://cdn.test/clip.m3u8?token=1' });
        assert.equal(instances.length, 1, 'a look-alike cross-origin URL is still rejected');

        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://cdn.test/clip.m3u8' });
        assert.equal(instances.length, 2, 'the floating media element’s own URL is accepted');
    });

    await runTest('page-api fixes: attach-hls accepts a URL declared only by a <source> child', () => {
        const instances = [];
        class FakeHls2 {
            static isSupported() {
                return true;
            }
            constructor() {
                instances.push(this);
            }
            loadSource(url) {
                this.loaded = url;
            }
            attachMedia() {}
            on() {}
            destroy() {}
        }
        FakeHls2.Events = { MANIFEST_PARSED: 'manifest' };
        // Media with no src/currentSrc of its own: the only declared URL is the <source> child,
        // which is exactly the detach-hls sender's trigger case (cross-origin CDN candidate).
        const sourceElement = { src: 'https://cdn.test/master.m3u8' };
        const video = {
            src: '',
            currentSrc: '',
            play: () => Promise.resolve(),
            querySelectorAll: (selector) => (selector === 'source' ? [sourceElement] : [])
        };
        const sandbox = createSandbox({ Hls: FakeHls2 });
        sandbox.document.querySelector = (selector) => (selector === '#fvp-wrapper video, #fvp-wrapper audio' ? video : null);
        load(sandbox, 'content/video-floating/page-api.js');

        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://cdn.test/other.m3u8' });
        assert.equal(instances.length, 0, 'a cross-origin URL the media never declared is rejected');

        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://cdn.test/master.m3u8' });
        assert.equal(instances.length, 1, 'the <source>-declared URL is accepted');
        assert.equal(instances[0].loaded, 'https://cdn.test/master.m3u8');
    });

    await runTest('page-api fixes: meter keys are strictly validated and only deleted while floating', () => {
        class FakeStorage {
            constructor(initial = {}) {
                this.data = new Map(Object.entries(initial));
            }
            get length() {
                return this.data.size;
            }
            key(index) {
                return [...this.data.keys()][index] ?? null;
            }
            getItem(key) {
                return this.data.has(key) ? this.data.get(key) : null;
            }
            setItem(key, value) {
                this.data.set(key, String(value));
            }
            removeItem(key) {
                this.data.delete(key);
            }
        }
        const timers = fakeTimers();
        const sandbox = createSandbox({
            localStorage: new FakeStorage({
                vip_locked_movie_2061: '1',
                'vip_watch_sec_bad;domain=.evil.test': '90',
                'vip_watch_sec_bad=1': '90',
                theme: 'dark'
            }),
            sessionStorage: new FakeStorage({}),
            setTimeout: timers.setTimeout,
            clearTimeout: timers.clearTimeout
        });
        sandbox.document.cookie = '';
        load(sandbox, 'content/video-floating/page-api.js');

        assert.equal(sandbox.__fvpPreviewMeterStopped, true, 'detection still flags the metered site');
        assert.equal(sandbox.localStorage.getItem('vip_locked_movie_2061'), '1', 'no storage is mutated before a float signal');
        assert.equal(sandbox.document.cookie, '', 'no cookie is written before a float signal');

        bridge(sandbox, { type: 'fvp-page-guard-mode', active: true });
        assert.equal(sandbox.localStorage.getItem('vip_locked_movie_2061'), null, 'the strictly valid key is dropped once floating');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_bad;domain=.evil.test'), '90', 'a key with cookie separators is never touched');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_bad=1'), '90', 'a key with an equals sign is never touched');
        assert.equal(sandbox.localStorage.getItem('theme'), 'dark', 'unrelated state is untouched');
        assert.equal(sandbox.document.cookie.includes('vip_locked_movie_2061='), true, 'the validated key is the one used for cookie deletion');
        assert.equal(sandbox.document.cookie.includes('evil.test'), false, 'an invalid key never reaches document.cookie');
    });

    await runTest('page-api fixes: guard keep-alive ignores absent-player ticks and resets for a new instance', async () => {
        const intervals = [];
        const cleared = [];
        const table = {};
        const art = {
            e: table,
            on(name, fn) {
                (table[name] = table[name] || []).push({ fn });
            },
            off(name, fn) {
                const list = table[name] || [];
                const next = list.filter((entry) => entry.fn !== fn);
                if (next.length) table[name] = next;
                else delete table[name];
            }
        };
        const checkSeekLimit = () => {
            const maxWatchedTime = 0;
            return maxWatchedTime > 0;
        };
        art.on('seek', checkSeekLimit);
        art.on('video:seeked', checkSeekLimit);
        const sandbox = createSandbox({
            setInterval(fn) {
                intervals.push(fn);
                return intervals.length;
            },
            clearInterval(id) {
                cleared.push(id);
            }
        });
        sandbox.artInstance = art;
        load(sandbox, 'content/video-floating/page-api.js');
        bridge(sandbox, { type: 'fvp-page-suspend-guards' });
        assert.equal(table.seek, undefined, 'the cap is detached first');
        assert.equal(intervals.length, 1, 'a keep-alive sweep was scheduled');

        sandbox.artInstance = null;
        for (let i = 0; i < 12; i += 1) intervals[0]();
        assert.deepEqual(cleared, [], 'absent-player ticks do not spend the keep-alive budget');

        sandbox.artInstance = art;
        art.on('seek', checkSeekLimit);
        intervals[0]();
        assert.equal(table.seek, undefined, 'the rebuilt cap is still swept after absent ticks');
        assert.deepEqual(cleared, [], 'the keep-alive budget survives until real player ticks spend it');
        art.on('seek', checkSeekLimit);
        intervals[0]();
        assert.equal(table.seek, undefined, 'a later rebuild is swept too');
    });

    await runTest('page-api fixes: the seek confirmation is cancelled by a newer seek and by unfloat', () => {
        const makeMedia = () => {
            const attempts = [];
            const media = {
                duration: 300,
                _time: 5,
                attempts,
                get currentTime() {
                    return this._time;
                },
                set currentTime(value) {
                    attempts.push(value);
                    this._time = value;
                }
            };
            return media;
        };

        // Newer seek cancels the pending confirmation of the older one.
        const timers1 = fakeTimers();
        const media1 = makeMedia();
        const sandbox1 = createSandbox({ setTimeout: timers1.setTimeout, clearTimeout: timers1.clearTimeout });
        sandbox1.artInstance = { video: media1 };
        load(sandbox1, 'content/video-floating/page-api.js');
        bridge(sandbox1, { type: 'fvp-page-seek', time: 100 });
        bridge(sandbox1, { type: 'fvp-page-seek', time: 50 });
        media1._time = 5;
        timers1.fire(700);
        assert.deepEqual(media1.attempts, [100, 50, 50], 'only the newest seek confirms (once, at 50); the stale timer never re-seeks to 100');

        // Unfloat (guard-mode off) cancels the pending confirmation.
        const timers2 = fakeTimers();
        const media2 = makeMedia();
        const sandbox2 = createSandbox({ setTimeout: timers2.setTimeout, clearTimeout: timers2.clearTimeout });
        sandbox2.artInstance = { video: media2 };
        load(sandbox2, 'content/video-floating/page-api.js');
        bridge(sandbox2, { type: 'fvp-page-seek', time: 100 });
        media2._time = 5;
        bridge(sandbox2, { type: 'fvp-page-guard-mode', active: false });
        timers2.fire(700);
        assert.deepEqual(media2.attempts, [100], 'no confirmation seek lands after unfloat');
    });

    await runTest('page-api fixes: VideoJS detection and quality reads survive null/thowing players', () => {
        // No floating media, but a VideoJS global exists: detection must not dereference null.
        const sandbox = createSandbox({ videojs: { getPlayer: () => null } });
        load(sandbox, 'content/video-floating/page-api.js');
        bridge(sandbox, { type: 'fvp-page-get-quality' });
        const empty = sandbox.posted.filter((entry) => entry.message.type === 'fvp-page-quality-result').pop();
        assert.equal(empty.message.detail.length, 0, 'a null media element still gets an (empty) quality reply');

        // A detector whose getLevels throws must not prevent the reply.
        const video = { player: { qualityLevels: () => { throw new Error('boom'); } }, querySelectorAll: () => [] };
        const sandbox2 = createSandbox();
        sandbox2.document.querySelector = (selector) => (selector === '#fvp-wrapper video, #fvp-wrapper audio' ? video : null);
        load(sandbox2, 'content/video-floating/page-api.js');
        bridge(sandbox2, { type: 'fvp-page-get-quality' });
        const failed = sandbox2.posted.filter((entry) => entry.message.type === 'fvp-page-quality-result').pop();
        assert.equal(failed.message.detail.length, 0, 'a throwing getLevels still posts an empty result');
    });

    await runTest('page-api fixes: seek nudges the bridge-attached HLS instance', () => {
        const instances = [];
        class FakeHls {
            static isSupported() {
                return true;
            }
            constructor() {
                instances.push(this);
                this.loads = [];
            }
            loadSource() {}
            attachMedia() {}
            on() {}
            destroy() {}
            startLoad(position) {
                this.loads.push(position);
            }
        }
        FakeHls.Events = { MANIFEST_PARSED: 'manifest' };
        const video = {
            src: '',
            currentSrc: '',
            duration: 300,
            _time: 0,
            attempts: [],
            get currentTime() {
                return this._time;
            },
            set currentTime(value) {
                this.attempts.push(value);
                this._time = value;
            },
            play: () => Promise.resolve()
        };
        const sandbox = createSandbox({ Hls: FakeHls });
        sandbox.document.querySelector = (selector) => (selector === '#fvp-wrapper video, #fvp-wrapper audio' ? video : null);
        load(sandbox, 'content/video-floating/page-api.js');
        bridge(sandbox, { type: 'fvp-page-attach-hls', url: 'https://victim.test/list.m3u8' });
        assert.equal(instances.length, 1, 'the bridge attached an HLS instance');

        bridge(sandbox, { type: 'fvp-page-seek', time: 120 });
        assert.deepEqual(video.attempts, [120]);
        assert.deepEqual(instances[0].loads, [120], 'the attached instance restarts loading at the seek position');
    });
};
