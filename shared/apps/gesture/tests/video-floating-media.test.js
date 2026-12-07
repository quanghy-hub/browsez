// Phát hiện và sắp thứ tự video của video-floating: bỏ video rỗng/đen, khử trùng lặp,
// nhận đủ video trên trang danh sách và giữ đúng thứ tự DOM.
const { sandbox, toMainContext } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    runTest('videoFloating detector: lọc bỏ các thẻ video rỗng/đen (readyState 0, không có source)', () => {
        const { isDetectableVideo } = sandbox.globalThis.GestureExtension.videoFloating.media.detector;

        // Video đen / rỗng không có source và readyState = 0
        const dummyVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: '',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? '' : null),
            querySelector: () => null,
            readyState: 0,
            videoWidth: 0,
            videoHeight: 0,
            duration: NaN,
            currentTime: 0,
            paused: true,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 0, right: 300, top: 0, bottom: 600 })
        };
        assert.equal(isDetectableVideo(dummyVideo), false);

        // Video thật có blob source hoặc readyState > 0
        const realVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: 'blob:https://www.tiktok.com/12345',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? 'blob:https://www.tiktok.com/12345' : null),
            querySelector: () => null,
            readyState: 4,
            videoWidth: 576,
            videoHeight: 1024,
            duration: 15.5,
            currentTime: 2,
            paused: false,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 0, right: 300, top: 0, bottom: 600 })
        };
        assert.equal(isDetectableVideo(realVideo), true);
    });

    runTest('videoFloating detector: getDirectVideos khử trùng lặp và loại bỏ video rỗng', () => {
        const { getDirectVideos } = sandbox.globalThis.GestureExtension.videoFloating.media.detector;
        const utils = sandbox.globalThis.GestureExtension.videoFloating.core.utils;

        const dummyVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: '',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? '' : null),
            querySelector: () => null,
            closest: () => null,
            readyState: 0,
            videoWidth: 0,
            videoHeight: 0,
            duration: NaN,
            currentTime: 0,
            paused: true,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 10, right: 310, top: 10, bottom: 610 })
        };

        const activeVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: 'blob:https://www.tiktok.com/active-video',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? 'blob:https://www.tiktok.com/active-video' : null),
            querySelector: () => null,
            closest: () => null,
            readyState: 4,
            videoWidth: 576,
            videoHeight: 1024,
            duration: 20,
            currentTime: 5,
            paused: false,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 10, right: 310, top: 10, bottom: 610 })
        };

        const origQueryAllDeep = utils.queryAllDeep;
        try {
            utils.queryAllDeep = () => [dummyVideo, activeVideo];
            const detected = getDirectVideos();
            // Chỉ nhận diện 1 video thật, loại bỏ hoàn toàn dummy video
            assert.equal(detected.length, 1);
            assert.equal(detected[0], activeVideo);
        } finally {
            utils.queryAllDeep = origQueryAllDeep;
        }
    });

    runTest('videoFloating detector: nhận diện đầy đủ hàng chục video trên trang danh sách', () => {
        const { getDirectVideos } = sandbox.globalThis.GestureExtension.videoFloating.media.detector;
        const utils = sandbox.globalThis.GestureExtension.videoFloating.core.utils;

        // Giả lập 25 video trên trang danh sách
        const videos = Array.from({ length: 25 }, (_, i) => ({
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: `https://example.com/video-${i}.mp4`,
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? `https://example.com/video-${i}.mp4` : null),
            querySelector: () => null,
            closest: () => null,
            readyState: 1,
            videoWidth: 320,
            videoHeight: 180,
            duration: 60,
            currentTime: 0,
            paused: true,
            getBoundingClientRect: () => ({
                width: 140,
                height: 80,
                left: (i % 5) * 150,
                right: (i % 5) * 150 + 140,
                top: Math.floor(i / 5) * 90,
                bottom: Math.floor(i / 5) * 90 + 80
            })
        }));

        const origQueryAllDeep = utils.queryAllDeep;
        try {
            utils.queryAllDeep = () => videos;
            const detected = getDirectVideos();
            // Bắt trọn vẹn 25 video
            assert.equal(detected.length, 25);
        } finally {
            utils.queryAllDeep = origQueryAllDeep;
        }
    });

    runTest('videoFloating: getVideos duy trì đúng thứ tự DOM khi floating video bất kỳ', () => {
        const ext = sandbox.globalThis.GestureExtension;
        const v1 = { id: 'v1', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const v2 = { id: 'v2', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const v3 = { id: 'v3', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const v4 = { id: 'v4', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const ph2 = { id: 'ph2', className: 'fvp-ph', isConnected: true };

        const ctx = {
            curVid: v2,
            ph: ph2,
            state: {},
            iframeVideoMap: new Map()
        };

        const utils = ext.videoFloating.core.utils;
        const origQueryAllDeep = utils.queryAllDeep;
        try {
            utils.queryAllDeep = () => [v1, ph2, v3, v4];
            const collection = ext.videoFloating.createVideoCollection(ctx, {
                $: () => null,
                getDirectVideos: () => [v1, v3, v4],
                getDirectVideoSequence: () => [v1, v3, v4],
                getTrackedIframeEntries: () => [],
                isFeatureEnabled: () => true,
                updateLeftPanelLayout: () => {}
            });

            const sequence = collection.getVideos();
            assert.deepEqual(toMainContext(sequence.map((v) => v.id)), ['v1', 'v2', 'v3', 'v4']);

            // Chuyển tiếp (+1) từ v2 phải ra v3 chứ không bật về v1
            const curIdx = sequence.indexOf(ctx.curVid);
            const nextIdx = (curIdx + 1) % sequence.length;
            assert.equal(sequence[nextIdx].id, 'v3');

            // Chuyển tiếp tiếp (+1) từ v3 phải ra v4
            const nextIdx2 = (nextIdx + 1) % sequence.length;
            assert.equal(sequence[nextIdx2].id, 'v4');
        } finally {
            utils.queryAllDeep = origQueryAllDeep;
        }
    });
};
