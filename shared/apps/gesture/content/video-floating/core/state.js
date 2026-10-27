(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.core = videoFloating.core || {};

    videoFloating.core.createContext = () => ({
        // Floating UI
        box: null,
        iconRef: null,
        menuRef: null,
        // Direct <video>/<audio> session
        curVid: null,
        origPar: null,
        ph: null,
        videoSequence: [],
        fitIdx: 0,
        zoomIdx: 0,
        rotationAngle: 0,
        // Floated player iframe session
        floatedIframe: null,
        // Routing key of the agent inside the floated iframe (see frame-channel.js); '' until it announces itself.
        floatedIframeKey: '',
        iframeOrigPar: null,
        iframePh: null,
        iframeOrigStyle: null,
        iframeStatePollTimer: 0,
        iframeVideoMap: new Map(),
        iframeFrameKeys: new WeakMap(),
        iframePlaybackState: {
            hasVideo: false,
            paused: true,
            muted: false,
            volume: 1,
            playbackRate: 1,
            currentTime: 0,
            duration: 0,
            bufferedEnd: 0,
            videoWidth: 0,
            videoHeight: 0,
            fitIdx: 0,
            zoomIdx: 0,
            rotationAngle: 0
        },
        state: {
            isDrag: false,
            isResize: false,
            startX: 0,
            startY: 0,
            initX: 0,
            initY: 0,
            initW: 0,
            initH: 0,
            resizeDir: '',
            idleTimer: null,
            rafId: null,
            isSeeking: false,
            seekDragActive: false,
            seekApplyRaf: 0,
            pendingSeekRatio: null,
            seekPreviewRatio: null,
            lastSeekCommitAt: 0,
            isSwitchingVideo: false,
            switchTransition: null,
            transitionTimer: 0
        },
        cleanup: []
    });
})();
