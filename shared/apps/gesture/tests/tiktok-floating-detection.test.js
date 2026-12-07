// Behaviour tests cho việc nhận diện video floating trên TikTok và host khác: video canvas
// opacity 0 đang phát, video preload của clip kế bên, và cùng quy tắc opacity 0 trên host khác.
const { createSandbox, createFakeVideo } = require('./tiktok-floating-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('tiktok.com: video đang phát có opacity 0 trong viewport xuất hiện trong sequence và đứng đầu getDirectVideos', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const playingVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/playing-video',
            paused: false,
            ended: false,
            readyState: 4,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        const secondaryVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/secondary-video',
            paused: true,
            readyState: 4,
            currentTime: 2,
            rect: { width: 300, height: 600, left: 400, right: 700, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '1' }
        });

        utils.queryAllDeep = () => [secondaryVideo, playingVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(playingVideo), 'playing opacity-0 video phải có trong getDirectVideoSequence');

        const vids = detector.getDirectVideos();
        assert.equal(vids[0], playingVideo, 'playing opacity-0 video phải đứng đầu getDirectVideos');
    });

    await runTest('tiktok.com: video preloaded tạm dừng chỉ lộ ~2% ở mép dưới viewport bị loại khỏi sequence', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const playingVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/playing-video',
            paused: false,
            ended: false,
            readyState: 4,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        const preloadedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/preloaded-neighbour',
            paused: true,
            readyState: 4,
            currentTime: 0,
            rect: { width: 300, height: 600, left: 50, right: 350, top: sandbox.innerHeight - 16, bottom: sandbox.innerHeight - 16 + 600 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '1' }
        });

        utils.queryAllDeep = () => [playingVideo, preloadedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(!seq.includes(preloadedVideo), 'preloaded neighbour video lộ ~2% không được có trong sequence');
        assert.ok(seq.includes(playingVideo), 'playing video phải có trong sequence');
    });

    await runTest('host khác: video opacity 0 đang phát trên màn hình được nhận, video tạm dừng bị loại bỏ', () => {
        const sandbox = createSandbox('https://example.com/watch');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const playingVideo = createFakeVideo({
            currentSrc: 'https://example.com/playing.mp4',
            paused: false,
            ended: false,
            readyState: 4,
            rect: { width: 400, height: 300, left: 50, right: 450, top: 50, bottom: 350 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        const pausedVideo = createFakeVideo({
            currentSrc: 'https://example.com/paused.mp4',
            paused: true,
            ended: false,
            readyState: 4,
            rect: { width: 400, height: 300, left: 50, right: 450, top: 400, bottom: 700 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        utils.queryAllDeep = () => [playingVideo, pausedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(playingVideo), 'video opacity 0 đang phát phải có trong sequence');
        assert.ok(!seq.includes(pausedVideo), 'video opacity 0 tạm dừng phải bị loại khỏi sequence');
    });

    await runTest('tiktok.com: video tạm dừng nằm trọn trong viewport vẫn được giữ lại', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const userPausedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/user-paused',
            paused: true,
            ended: false,
            readyState: 4,
            currentTime: 5,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '1' }
        });

        utils.queryAllDeep = () => [userPausedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(userPausedVideo), 'video tạm dừng nằm trọn trong viewport phải được giữ lại');
    });

    await runTest('tiktok.com: video opacity 0 do người dùng tạm dừng vẫn được giữ lại, bản preload opacity 0 ngoài viewport bị loại', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;
        const hidden = { display: 'block', visibility: 'visible', opacity: '0' };

        const userPausedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/user-paused-canvas',
            paused: true,
            currentTime: 5,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: hidden
        });
        const preloadedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/preloaded-hidden',
            paused: true,
            currentTime: 0,
            rect: { width: 300, height: 600, left: 50, right: 350, top: sandbox.innerHeight - 16, bottom: sandbox.innerHeight + 584 },
            computedStyle: hidden
        });

        utils.queryAllDeep = () => [userPausedVideo, preloadedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(userPausedVideo), 'video tạm dừng opacity 0 trong viewport phải được nhận');
        assert.ok(!seq.includes(preloadedVideo), 'bản preload opacity 0 ngoài viewport phải bị loại');
    });
};
