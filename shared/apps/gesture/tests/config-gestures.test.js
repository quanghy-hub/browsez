// Chuẩn hoá cấu hình và các helper gesture: normalizeHost/normalizeConfig, chặn theo host,
// pager nhảy nhiều trang và mobile scroll.
const { sandbox, toMainContext } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const {
        normalizeHost,
        normalizeConfig,
        getGestureSettings,
        isVideoFloatingBackgroundSeekExcluded,
        setVideoFloatingBackgroundSeekExcluded,
        isGestureHostExcluded,
        setGestureHostExcluded
    } = sandbox.globalThis.GestureExtension.shared.config;
    const { desktopPager, mobileScroll } = sandbox.globalThis.GestureExtension.gestures;

    runTest('normalizeHost: chuẩn hóa domain thông thường', () => {
        assert.equal(normalizeHost('google.com'), 'google.com');
        assert.equal(normalizeHost('GOOGLE.COM  '), 'google.com');
    });

    runTest('normalizeHost: loại bỏ www. của domain 3 cấp trở lên', () => {
        assert.equal(normalizeHost('www.google.com'), 'google.com');
        assert.equal(normalizeHost('www.sub.google.com'), 'sub.google.com');
    });

    runTest('normalizeHost: giữ nguyên www. nếu domain chỉ có 2 cấp', () => {
        assert.equal(normalizeHost('www.com'), 'www.com');
    });

    runTest('normalizeHost: tước bỏ protocol và các path/query rác', () => {
        assert.equal(normalizeHost('https://github.com/quanghy-hub/gesture'), 'github.com');
        assert.equal(normalizeHost('http://localhost:8080/popup.html?v=1'), '');
    });

    runTest('normalizeHost: loại bỏ ký tự đại diện wildcard (*.) ở đầu', () => {
        assert.equal(normalizeHost('*.google.com'), 'google.com');
        assert.equal(normalizeHost('www.*.google.com'), '');
    });

    runTest('normalizeHost: trả về chuỗi rỗng cho host không hợp lệ', () => {
        assert.equal(normalizeHost('invalid_host'), '');
        assert.equal(normalizeHost('...'), '');
        assert.equal(normalizeHost(''), '');
        assert.equal(normalizeHost(null), '');
    });

    runTest('normalizeConfig: TTS phụ đề — tốc độ là số trong khoảng cho phép, bỏ khoá TTS của các bản cũ', () => {
        const legacy = normalizeConfig({
            youtubeSubtitles: {
                ttsEngine: 'edge',
                ttsEdgeVoice: 'vi-VN-HoaiMyNeural',
                ttsServerUrl: 'http://127.0.0.1:18765',
                ttsRate: '3',
                ttsVoiceName: 'x'
            }
        }).youtubeSubtitles;
        assert.equal(legacy.ttsRate, 1.5, 'ttsRate cũ là chuỗi nên không được hiểu thành tốc độ mới');
        for (const key of ['ttsEngine', 'ttsEdgeVoice', 'ttsServerUrl', 'ttsVoiceName']) {
            assert.equal(key in legacy, false, `${key} không còn dùng`);
        }
        assert.equal(normalizeConfig({ youtubeSubtitles: { ttsRate: 2 } }).youtubeSubtitles.ttsRate, 2);
        assert.equal(normalizeConfig({ youtubeSubtitles: { ttsRate: 9 } }).youtubeSubtitles.ttsRate, 2.5);
        assert.equal(normalizeConfig({ youtubeSubtitles: { ttsRate: 0.1 } }).youtubeSubtitles.ttsRate, 0.5);
    });

    runTest('normalizeConfig: khôi phục giá trị mặc định cho cấu hình rỗng', () => {
        const config = toMainContext(normalizeConfig({}));
        assert.equal(config.version, 1);
        assert.equal(config.unblockCopy.enabled, true);
        assert.equal(config.quickSearch.columns, 5);
    });

    runTest('normalizeConfig: giới hạn (clamp) các số cấu hình ngoài tầm', () => {
        const config = toMainContext(
            normalizeConfig({
                quickSearch: { columns: 1, selectionDelay: 5000 }
            })
        );
        assert.equal(config.quickSearch.columns, 3);
        assert.equal(config.quickSearch.selectionDelay, 1000);
    });

    runTest('videoFloating: chặn riêng background seek theo host và subdomain', () => {
        const config = normalizeConfig({
            videoFloating: {
                backgroundSeekExcludedHosts: ['https://www.tiktok.com/foryou']
            }
        });
        assert.equal(isVideoFloatingBackgroundSeekExcluded(config, 'm.tiktok.com'), true);
        assert.equal(isVideoFloatingBackgroundSeekExcluded(config, 'youtube.com'), false);

        const next = setVideoFloatingBackgroundSeekExcluded(config, 'https://example.com/watch', true);
        assert.equal(isVideoFloatingBackgroundSeekExcluded(next, 'www.example.com'), true);
    });

    runTest('gestures: chặn riêng cử chỉ theo host và subdomain', () => {
        const config = normalizeConfig({
            gestures: {
                excludedHosts: ['https://www.tiktok.com/foryou']
            }
        });
        assert.equal(isGestureHostExcluded(config, 'm.tiktok.com'), true);
        assert.equal(isGestureHostExcluded(config, 'youtube.com'), false);

        const next = setGestureHostExcluded(config, 'https://example.com/watch', true);
        assert.equal(isGestureHostExcluded(next, 'www.example.com'), true);
    });

    runTest('gestures pager: buildHoppedHref suy diễn param query số', () => {
        const { buildHoppedHref } = desktopPager;

        // ?page=2 → next ?page=3 (step 1), nhảy 3 trang
        assert.equal(buildHoppedHref('https://x.com/t?page=2', 'https://x.com/t?page=3', 1, 3), 'https://x.com/t?page=5');
        // Lùi nhiều trang
        assert.equal(buildHoppedHref('https://x.com/t?page=10', 'https://x.com/t?page=9', -1, 2), 'https://x.com/t?page=8');
        // Không bị chặn trần khi nhảy xa về phía trước
        assert.equal(buildHoppedHref('https://x.com/t?page=1', 'https://x.com/t?page=2', 1, 99), 'https://x.com/t?page=100');
        // Param chưa có trên URL hiện tại: suy diễn ngược vị trí từ link next
        assert.equal(buildHoppedHref('https://x.com/t', 'https://x.com/t?page=4', 1, 2), 'https://x.com/t?page=5');
        // Giữ nguyên param không liên quan
        assert.equal(
            buildHoppedHref('https://x.com/t?sort=asc&page=2', 'https://x.com/t?sort=asc&page=3', 1, 2),
            'https://x.com/t?sort=asc&page=4'
        );
    });

    runTest('gestures pager: buildHoppedHref suy diễn segment path kết thúc bằng số', () => {
        const { buildHoppedHref } = desktopPager;

        assert.equal(buildHoppedHref('https://x.com/thread/10', 'https://x.com/thread/11', 1, 3), 'https://x.com/thread/13');
        assert.equal(
            buildHoppedHref('https://x.com/thread/20/page/5', 'https://x.com/thread/20/page/4', -1, 2),
            'https://x.com/thread/20/page/3'
        );
        // Path không có số → trả về null để caller fallback sang href gốc
        assert.equal(buildHoppedHref('https://x.com/thread/abc', 'https://x.com/thread/def', 1, 2), null);
    });

    runTest('gestures mobile scroll: getEdgeStrength theo cạnh và khoảng cách', () => {
        const { getEdgeStrength, clampScrollTop } = mobileScroll;
        sandbox.innerWidth = 400;

        // side='left': mạnh nhất ở mép trái, tuyến tính giảm dần
        assert.equal(getEdgeStrength(0, 40, 'left'), 1);
        assert.ok(Math.abs(getEdgeStrength(20, 40, 'left') - 0.5) < 1e-9);
        assert.equal(getEdgeStrength(40, 40, 'left'), 0);
        // side='right': mạnh nhất ở mép phải
        assert.equal(getEdgeStrength(400, 40, 'right'), 1);
        assert.equal(getEdgeStrength(0, 40, 'right'), 0);
        // side='both' (mặc định): hai mép đều mạnh, giữa màn hình = 0
        assert.equal(getEdgeStrength(0, 40, 'both'), 1);
        assert.equal(getEdgeStrength(200, 40, 'both'), 0);
        assert.ok(Math.abs(getEdgeStrength(380, 40, 'both') - 0.5) < 1e-9);

        const element = { scrollHeight: 1000, clientHeight: 100 };
        assert.equal(clampScrollTop(-50, element), 0);
        assert.equal(clampScrollTop(2000, element), 900);
        assert.equal(clampScrollTop(500, element), 500);
    });

    runTest('normalizeConfig: cờ _isNormalized không còn bỏ qua chuẩn hoá', () => {
        // Trước đây _isNormalized: true làm normalizeConfig trả nguyên object (bypass),
        // nên config merge từ cloud thiếu subkey sẽ vỡ khi truy cập sâu. Nay cờ chỉ còn
        // là dấu đã chuẩn hoá: mọi config đều qua merge mặc định + clamp như thường.
        const raw = {
            _isNormalized: true,
            customKey: 'hello',
            forum: { defaults: { minWidth: 99999 } },
            gestures: { desktop: { enabled: true, lpress: { enabled: true, mode: 'bg', ms: 500 } } }
        };
        const config = normalizeConfig(raw);
        assert.notEqual(config, raw);
        assert.equal(config._isNormalized, true);
        assert.ok(config.gestures.mobile, 'subkey thiếu được merge mặc định');
        assert.ok(config.forum.defaults.minWidth <= 4000, 'giá trị vượt trần bị clamp thay vì giữ nguyên');
    });

    runTest('getGestureSettings: chịu được config cũ chưa có closeTab', () => {
        const settings = getGestureSettings({
            _isNormalized: true,
            gestures: {
                desktop: {
                    enabled: true,
                    lpress: { enabled: true, mode: 'bg', ms: 500 },
                    rclick: { enabled: true, mode: 'fg' },
                    pager: { enabled: true, hops: 3 }
                },
                mobile: {
                    enabled: true,
                    lpress: { enabled: true, mode: 'bg', ms: 500 },
                    edge: { enabled: false, width: 40, speed: 3, side: 'both' }
                }
            }
        });
        assert.equal(settings.closeTab.enabled, false);
        assert.equal(settings.closeTab.ms, 150);
    });
};
