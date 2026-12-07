// Behaviour tests cho videoSwitcher trên TikTok: bấm nút next/prev của feed khi sequence
// chỉ có video hiện tại, theo dõi sự kiện playing sau khi chuyển clip và bỏ qua video
// nằm trong #fvp-wrapper.
const { createSandbox, createFakeVideo } = require('./tiktok-floating-helpers.js');

const createSwitcherHarness = (sandbox, queryMap = {}) => {
    sandbox.document.querySelector = (sel) => queryMap[sel] || null;
    const fakeVideo = createFakeVideo();
    const ctx = {
        curVid: fakeVideo,
        box: { style: { display: 'flex' } },
        state: {}
    };
    const deps = {
        el: () => ({}),
        $: () => ({}),
        updatePlaybackOverlayUI() {}
    };
    const videoCollection = {
        getVideos: () => [fakeVideo]
    };
    const videoLifecycle = {};
    const switcher = sandbox.GestureExtension.videoFloating.createVideoSwitcher(
        ctx,
        deps,
        videoCollection,
        videoLifecycle
    );
    return { switcher, ctx, fakeVideo };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('tiktok.com videoSwitcher: dir +1 khi sequence chỉ có video hiện tại -> bấm nút next một lần, không bấm prev', () => {
        const sandbox = createSandbox();
        let nextClicked = 0;
        let prevClicked = 0;
        const nextButton = { disabled: false, click: () => { nextClicked++; } };
        const prevButton = { disabled: false, click: () => { prevClicked++; } };

        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton,
            '[data-e2e="feed-navigation-prev"]': prevButton
        });

        let floatFuncCalled = false;
        switcher.switchVid(1, () => { floatFuncCalled = true; }, () => {});

        assert.equal(nextClicked, 1, 'nút next phải được bấm đúng một lần');
        assert.equal(prevClicked, 0, 'nút prev không được bấm');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');
    });

    await runTest('tiktok.com videoSwitcher: dir -1 khi sequence chỉ có video hiện tại -> bấm nút prev một lần', () => {
        const sandbox = createSandbox();
        let prevClicked = 0;
        const prevButton = { disabled: false, click: () => { prevClicked++; } };

        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-prev"]': prevButton
        });

        let floatFuncCalled = false;
        switcher.switchVid(-1, () => { floatFuncCalled = true; }, () => {});

        assert.equal(prevClicked, 1, 'nút prev phải được bấm đúng một lần');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');
    });

    await runTest('tiktok.com videoSwitcher: nút next có disabled=true -> không bấm và không ném lỗi', () => {
        const sandbox = createSandbox();
        let nextClicked = 0;
        const nextButton = { disabled: true, click: () => { nextClicked++; } };

        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        let floatFuncCalled = false;
        assert.doesNotThrow(() => {
            switcher.switchVid(1, () => { floatFuncCalled = true; }, () => {});
        });
        assert.equal(nextClicked, 0, 'nút disabled không được bấm');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');
    });

    await runTest('tiktok.com videoSwitcher: không có nút điều hướng trong DOM -> không ném lỗi, floatFunc không được gọi', () => {
        const sandbox = createSandbox();
        const { switcher } = createSwitcherHarness(sandbox, {});

        let floatFuncCalled = false;
        assert.doesNotThrow(() => {
            switcher.switchVid(1, () => { floatFuncCalled = true; }, () => {});
            switcher.switchVid(-1, () => { floatFuncCalled = true; }, () => {});
        });
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi khi không có button trong DOM');
    });

    await runTest('tiktok.com videoSwitcher: sau khi click, sự kiện playing từ video hợp lệ kích hoạt floatFunc một lần sau 80 ms', () => {
        const sandbox = createSandbox();
        let nextClicked = 0;
        const nextButton = { disabled: false, click: () => { nextClicked++; } };
        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        let floatedVideo = null;
        let callCount = 0;
        switcher.switchVid(1, (v) => {
            floatedVideo = v;
            callCount++;
        });

        assert.equal(nextClicked, 1, 'nút next phải được bấm');
        assert.equal(callCount, 0, 'floatFunc chưa được gọi trước khi có sự kiện playing');

        const playingVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: () => null
        });

        sandbox.dispatchEvent({ type: 'playing', target: playingVideo });
        assert.equal(callCount, 0, 'floatFunc chưa được gọi ngay lập tức trước 80 ms');

        sandbox.advanceTimersByTime(80);
        assert.equal(callCount, 1, 'floatFunc phải được gọi đúng 1 lần sau 80 ms');
        assert.equal(floatedVideo, playingVideo, 'floatFunc phải nhận đúng video phát');

        sandbox.dispatchEvent({ type: 'playing', target: playingVideo });
        sandbox.advanceTimersByTime(100);
        assert.equal(callCount, 1, 'floatFunc không được gọi thêm lần thứ hai');
    });

    await runTest('tiktok.com videoSwitcher: sự kiện từ video nằm trong #fvp-wrapper bị bỏ qua', () => {
        const sandbox = createSandbox();
        const nextButton = { disabled: false, click: () => {} };
        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        let floatedVideo = null;
        let callCount = 0;
        switcher.switchVid(1, (v) => {
            floatedVideo = v;
            callCount++;
        });

        const insideWrapperVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: (sel) => (sel === '#fvp-wrapper' ? {} : null)
        });

        sandbox.dispatchEvent({ type: 'playing', target: insideWrapperVideo });
        sandbox.advanceTimersByTime(100);
        assert.equal(callCount, 0, 'sự kiện từ video bên trong #fvp-wrapper không được kích hoạt floatFunc');

        const validVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: () => null
        });
        sandbox.dispatchEvent({ type: 'play', target: validVideo });
        sandbox.advanceTimersByTime(80);
        assert.equal(callCount, 1, 'sự kiện từ video hợp lệ bên ngoài #fvp-wrapper kích hoạt floatFunc');
        assert.equal(floatedVideo, validVideo);
    });

    await runTest('tiktok.com videoSwitcher: lần advance thứ hai hủy bỏ lượt follow đang chờ trước đó', () => {
        const sandbox = createSandbox();
        const nextButton = { disabled: false, click: () => {} };
        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        const calls = [];
        switcher.switchVid(1, (v) => {
            calls.push({ id: 1, video: v });
        });

        switcher.switchVid(1, (v) => {
            calls.push({ id: 2, video: v });
        });

        const secondVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: () => null
        });

        sandbox.dispatchEvent({ type: 'playing', target: secondVideo });
        sandbox.advanceTimersByTime(80);

        assert.equal(calls.length, 1, 'floatFunc chỉ được gọi đúng một lần duy nhất');
        assert.equal(calls[0].id, 2, 'chỉ callback của lần advance thứ hai được thực thi');
        assert.equal(calls[0].video, secondVideo, 'nhận đúng video của lần thứ hai');
    });

    await runTest('tiktok.com videoSwitcher: không có nút điều hướng thì không đăng ký listener nào', () => {
        const sandbox = createSandbox();
        let addListenerCalled = false;
        const originalAddEventListener = sandbox.addEventListener;
        sandbox.addEventListener = (type, handler, capture) => {
            addListenerCalled = true;
            return originalAddEventListener(type, handler, capture);
        };

        const { switcher } = createSwitcherHarness(sandbox, {});

        let floatFuncCalled = false;
        switcher.switchVid(1, () => { floatFuncCalled = true; });
        switcher.switchVid(-1, () => { floatFuncCalled = true; });

        assert.equal(addListenerCalled, false, 'window.addEventListener không được gọi khi không có button');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');

        let addListenerCalledDisabled = false;
        const disabledButton = { disabled: true, click: () => {} };
        sandbox.document.querySelector = () => disabledButton;
        sandbox.addEventListener = () => { addListenerCalledDisabled = true; };
        switcher.switchVid(1, () => {});
        assert.equal(addListenerCalledDisabled, false, 'window.addEventListener không được gọi khi button disabled');
    });
};
