// Hardening cho page-api (bridge trang gốc của video-floating): đổi quality, gỡ giới hạn
// xem thử, seek + HLS, chặn lộ tiến trình phát và đồng hồ xem thử.
const { createSandbox, load, pageWindow, wait } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('security: page-api chỉ đổi quality sang level mà player đang có (không gán src lạ)', () => {
        const sources = [
            { src: 'https://cdn.victim.test/360.mp4', getAttribute: (name) => (name === 'label' ? '360p' : null) },
            { src: 'https://cdn.victim.test/720.mp4', getAttribute: (name) => (name === 'label' ? '720p' : null) }
        ];
        const video = { src: sources[0].src, currentSrc: sources[0].src, currentTime: 0, paused: true, querySelectorAll: () => sources };
        const sandbox = createSandbox();
        sandbox.document.querySelector = (selector) =>
            selector === 'video, audio' || selector === '#fvp-wrapper video, #fvp-wrapper audio' ? video : null;
        load(sandbox, 'content/video-floating/page-api.js');
        const send = (item) =>
            sandbox.emit('message', {
                source: pageWindow(sandbox),
                data: { source: 'fvp-page-bridge', type: 'fvp-page-set-quality', item }
            });

        // Both guards: same window AND the bridge marker. Neither a marker-less message nor a
        // message from another window may change the quality.
        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { type: 'fvp-page-set-quality', item: { type: 'src', value: sources[1].src } }
        });
        sandbox.emit('message', {
            source: {},
            data: { source: 'fvp-page-bridge', type: 'fvp-page-set-quality', item: { type: 'src', value: sources[1].src } }
        });
        assert.equal(video.src, sources[0].src, 'message without the marker or from another window is ignored');

        send({ type: 'src', value: 'https://evil.test/payload.mp4', label: 'x' });
        assert.equal(video.src, sources[0].src, 'foreign URL must not be assigned to video.src');

        send({ type: 'src', value: sources[1].src, label: '720p' });
        assert.equal(video.src, sources[1].src);
    });

    await runTest('security: page-api chỉ gỡ giới hạn xem trước của player, giữ nguyên các listener khác', async () => {
        // Artplayer emitter shape: instance.e is the live table of {name: [{fn, ctx}]}, off() filters
        // by function identity and drops the key when the list empties.
        const makeArt = () => {
            const table = {};
            const art = {
                e: table,
                on(name, fn) {
                    (table[name] = table[name] || []).push({ fn });
                },
                off(name, fn) {
                    const list = table[name];
                    if (!list) return;
                    const next = list.filter((entry) => entry.fn !== fn);
                    if (next.length) table[name] = next;
                    else delete table[name];
                }
            };
            return art;
        };
        const art = makeArt();
        const calls = { limit: 0, progress: 0, timer: 0, seeked: 0 };
        const checkSeekLimit = () => {
            calls.limit += 1;
            return false;
        };
        const checkSeekLimitOnProgress = () => {
            if (checkSeekLimit()) return;
            calls.progress += 1;
        };
        const checkSeekLimitOnPause = () => {
            checkSeekLimit();
        };
        const controlTimer = () => {
            calls.timer += 1;
        };
        const otherSeeked = () => {
            calls.seeked += 1;
        };
        art.on('seek', checkSeekLimit);
        art.on('video:seeking', checkSeekLimit);
        art.on('video:seeked', checkSeekLimit);
        art.on('video:seeked', otherSeeked);
        art.on('video:timeupdate', checkSeekLimitOnProgress);
        art.on('video:timeupdate', controlTimer);
        art.on('video:pause', checkSeekLimitOnPause);

        const sandbox = createSandbox();
        sandbox.artInstance = art;
        load(sandbox, 'content/video-floating/page-api.js');
        const suspend = (options = {}) => {
            const { from = pageWindow(sandbox), marker = 'fvp-page-bridge' } = options;
            sandbox.emit('message', { source: from, data: { source: marker, type: 'fvp-page-suspend-guards' } });
        };

        suspend({ marker: 'other-bridge' });
        suspend({ from: {} });
        assert.equal(art.e.seek.length, 1, 'a message without the marker or from another window leaves the cap in place');

        suspend();
        assert.equal(art.e.seek, undefined, 'the seek guard is detached');
        assert.equal(art.e['video:seeking'], undefined, 'the seeking guard is detached');
        assert.deepEqual(
            art.e['video:seeked'].map((entry) => entry.fn),
            [otherSeeked],
            'unrelated seeked listeners stay attached'
        );
        assert.deepEqual(
            art.e['video:timeupdate'].map((entry) => entry.fn),
            [controlTimer],
            'unrelated timeupdate listeners stay attached'
        );
        assert.equal(art.e['video:pause'], undefined, 'the pause guard is detached');

        // Nothing left can clamp playback back to the preview limit.
        art.e['video:timeupdate'].forEach((entry) => entry.fn());
        assert.equal(calls.limit, 0, 'the cap function never runs again');
        assert.equal(calls.timer, 1, 'the player keeps its own timers');
    });

    await runTest('security: page-api đặt lại vị trí phát và khởi động lại HLS sau khi player chặn tua', async () => {
        const attempts = [];
        const loads = [];
        const media = {
            duration: 300,
            _time: 5,
            get currentTime() {
                return this._time;
            },
            set currentTime(value) {
                attempts.push(value);
                // A player that refuses the first forward jump and accepts the retry.
                if (attempts.length === 1 && value > this._time + 4) return;
                this._time = value;
            }
        };
        const sandbox = createSandbox();
        sandbox.artInstance = { video: media };
        sandbox.hlsInstance = {
            startLoad(position) {
                loads.push(position);
            }
        };
        load(sandbox, 'content/video-floating/page-api.js');
        const seek = (data) => sandbox.emit('message', { source: pageWindow(sandbox), data: { source: 'fvp-page-bridge', ...data } });

        seek({ type: 'fvp-page-seek', ratio: 0.5, ignored: true, source: 'other-bridge' });
        assert.deepEqual(attempts, [], 'only our bridge marker drives the seek');

        seek({ type: 'fvp-page-seek', ratio: 0.5 });
        assert.deepEqual(attempts, [150], 'the requested ratio maps to a position inside the duration');
        assert.deepEqual(loads, [150], 'segment loading restarts at the new position');

        await wait(800);
        assert.deepEqual(attempts, [150, 150], 'a player that clamped the jump gets one more attempt');
        assert.equal(media.currentTime, 150, 'the position holds after the retry');
        assert.deepEqual(loads, [150, 150], 'the retry restarts loading again');
    });

    await runTest('security: page-api chặn trang gốc đọc tiến trình phát khi player đang nổi', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/page-api.js');
        const seen = [];
        sandbox.addEventListener('message', (e) => seen.push(e.data && e.data.type));
        const fromChild = { name: 'player-frame' };
        const event = (data, source = fromChild) => ({
            source,
            data,
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        const setGuardMode = (active) =>
            sandbox.emit('message', event({ source: 'fvp-page-bridge', type: 'fvp-page-guard-mode', active }, pageWindow(sandbox)));

        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 120 }));
        assert.deepEqual(seen, ['PLAYER_PROGRESS'], 'progress passes while nothing is floating');

        setGuardMode(true);
        seen.length = 0;
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 120, limitReached: true }));
        sandbox.emit('message', event({ type: 'timeupdate', currentTime: 121 }));
        sandbox.emit('message', event({ currentTime: 122 }));
        assert.deepEqual(seen, [undefined], 'a bare currentTime field is not a progress shape and passes');
        seen.length = 0;
        sandbox.emit('message', event({ type: 'fvp-iframe-videos', count: 1 }));
        assert.deepEqual(seen, ['fvp-iframe-videos'], 'frame bookkeeping still reaches the extension');
        sandbox.emit('message', event({ type: 'fvp-page-seek', ratio: 0.1 }, pageWindow(sandbox)));
        assert.deepEqual(seen, ['fvp-iframe-videos', 'fvp-page-seek'], 'bridge messages from this window still pass');

        setGuardMode(false);
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 130 }));
        assert.equal(seen[seen.length - 1], 'PLAYER_PROGRESS', 'normal metering resumes once the float ends');
    });

    await runTest('security: page-api gỡ lại giới hạn khi player dựng lại listener', () => {
        const intervals = [];
        const sandbox = createSandbox({
            setInterval: (fn) => {
                intervals.push(fn);
                return intervals.length;
            }
        });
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
        // The real guard reads maxWatchedTime, which is how the sweep recognises it after a rebuild.
        const checkSeekLimit = () => {
            const maxWatchedTime = 0;
            return maxWatchedTime > 0;
        };
        const otherSeeked = () => {};
        art.on('seek', checkSeekLimit);
        art.on('video:seeked', checkSeekLimit);
        art.on('video:seeked', otherSeeked);
        sandbox.artInstance = art;
        load(sandbox, 'content/video-floating/page-api.js');
        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { source: 'fvp-page-bridge', type: 'fvp-page-suspend-guards' }
        });
        assert.equal(table.seek, undefined, 'the cap is detached first');

        // A rebuilt player hands back the same guard function on a fresh registration.
        art.on('seek', checkSeekLimit);
        assert.equal(table.seek.length, 1, 'the guard is back');
        assert.equal(intervals.length, 1, 'a keep-alive sweep was scheduled after the detach');
        intervals[0]();
        assert.equal(table.seek, undefined, 'the keep-alive detaches it again');
        assert.deepEqual(
            table['video:seeked'].map((entry) => entry.fn),
            [otherSeeked],
            'the player keeps its own listeners'
        );
    });

    await runTest('security: page-api nhận diện đồng hồ xem thử bằng cách đọc, không vá API trang', () => {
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

        const nativeSetItem = FakeStorage.prototype.setItem;
        const timeouts = [];
        const setIntervalStub = () => 0;
        const clearIntervalStub = () => {};
        const sandbox = createSandbox({
            Storage: FakeStorage,
            localStorage: new FakeStorage({ vip_locked_movie_2061: '1', vip_watch_sec_movie_2061: '90', theme: 'dark' }),
            sessionStorage: new FakeStorage({ vip_watch_sec_movie_2061: '90' }),
            setInterval: setIntervalStub,
            clearInterval: clearIntervalStub,
            setTimeout: (fn, delay) => {
                timeouts.push({ fn, delay });
                return timeouts.length;
            }
        });
        load(sandbox, 'content/video-floating/page-api.js');

        // A spent allowance from an earlier visit is only dropped once this frame actually floats
        // the metered player: detection at load flags the tab but must not destroy page state on sight.
        assert.equal(sandbox.localStorage.getItem('vip_locked_movie_2061'), '1', 'a leftover lock is kept until the player floats');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_movie_2061'), '90', 'the spent allowance is kept until the player floats');
        assert.equal(sandbox.sessionStorage.getItem('vip_watch_sec_movie_2061'), '90', 'session copies are kept too');
        assert.equal(sandbox.localStorage.getItem('theme'), 'dark', 'unrelated page state is untouched');
        assert.equal(sandbox.__fvpPreviewMeterStopped, true, 'a stale meter key proves this site meters previews');

        // No hook: the page keeps its own timer and storage methods.
        assert.equal(sandbox.setInterval, setIntervalStub, 'setInterval is the page native');
        assert.equal(sandbox.clearInterval, clearIntervalStub, 'clearInterval is the page native');
        assert.equal(FakeStorage.prototype.setItem, nativeSetItem, 'setItem is the page native');
        sandbox.localStorage.setItem('vip_watch_sec_movie_1', '5');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_movie_1'), '5', 'a meter write lands untouched');

        // Floating the metered site's player (guard-mode on via the bridge) is what drops the keys.
        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { source: 'fvp-page-bridge', type: 'fvp-page-guard-mode', active: true }
        });
        assert.equal(sandbox.localStorage.getItem('vip_locked_movie_2061'), null, 'the leftover lock is dropped once the player floats');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_movie_2061'), null, 'the allowance is dropped once the player floats');
        assert.equal(sandbox.sessionStorage.getItem('vip_watch_sec_movie_2061'), null, 'session copies go too');

        // With the meter known, the page is deaf to its own player's progress: a reported position past
        // the allowance is what locks a long video even when nothing is floating.
        const seenByPage = [];
        sandbox.addEventListener('message', (event) => seenByPage.push(event.data?.type));
        const fromChild = (data) => ({
            source: { name: 'player-frame' },
            data,
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        sandbox.emit('message', fromChild({ type: 'PLAYER_PROGRESS', currentTime: 127 }));
        assert.deepEqual(seenByPage, [], 'progress past the allowance never reaches the page');
        sandbox.emit('message', fromChild({ type: 'fvp-iframe-videos', count: 1 }));
        assert.deepEqual(seenByPage, ['fvp-iframe-videos'], 'frame bookkeeping still gets through');

        // A page that starts metering later is caught by the delayed read, without a hook.
        const laterTimeouts = [];
        const later = createSandbox({
            Storage: FakeStorage,
            localStorage: new FakeStorage({}),
            sessionStorage: new FakeStorage({}),
            setTimeout: (fn, delay) => {
                laterTimeouts.push({ fn, delay });
                return laterTimeouts.length;
            }
        });
        load(later, 'content/video-floating/page-api.js');
        assert.ok(!later.__fvpPreviewMeterStopped, 'a page without the meter is not flagged');
        later.localStorage.setItem('vip_watch_sec_movie_9', '12');
        laterTimeouts[0].fn();
        assert.equal(later.__fvpPreviewMeterStopped, true, 'the meter key is what flags the tab');
        assert.equal(later.localStorage.getItem('vip_watch_sec_movie_9'), '12', 'the key survives detection until the player floats');
        later.emit('message', {
            source: pageWindow(later),
            data: { source: 'fvp-page-bridge', type: 'fvp-page-guard-mode', active: true }
        });
        assert.equal(later.localStorage.getItem('vip_watch_sec_movie_9'), null, 'the spent key is dropped once the player floats');
    });
};
