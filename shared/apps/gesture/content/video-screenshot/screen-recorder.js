(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});

    const showRecorderToast = (message) => {
        ext.shared.toastCore?.createToast?.(message, window.innerWidth / 2, window.innerHeight / 2, 2600);
    };

    videoScreenshot.createScreenRecorder = (ctx, regionCapture) => {
        const { CONFIG, buildRecordingFilename, fallbackDownload } = videoScreenshot;

        let recorder = null;
        let recorderStream = null;
        let recorderCanvasStream = null;
        let recorderChunks = [];
        let recorderBytes = 0;
        let startingRecording = false;
        // Set when stop() has been requested but the async 'stop' event has not fired yet:
        // a second stop must not run cleanup (which would discard buffered chunks).
        let stoppingRecording = false;
        // Set by finalizeRecording so the buffered chunks are turned into a Blob/download
        // exactly once, even if a late 'stop' event fires after a direct finalize.
        let recorderFinalized = false;
        // Bumped by cleanupRecorder so an async start that is cancelled mid-setup
        // (feature disabled, share ended) aborts instead of creating a recorder.
        let startGeneration = 0;
        let recorderMimeType = '';
        let lastDrawnVideoTime = null;
        let stopFallbackTimer = 0;
        let overlaysSuspended = false;

        const makeAbortError = (message) => {
            const error = new Error(message);
            error.name = 'AbortError';
            return error;
        };

        // Chunks accumulate in RAM until stop, so cap the total and finalize a partial
        // recording instead of letting a long record OOM the tab.
        const MAX_RECORDING_BYTES = 1024 * 1024 * 1024;
        let recorderCanvas = null;
        let recorderContext = null;
        let recorderVideo = null;
        let recorderRafId = 0;
        let recorderRvfcId = 0;
        let recorderControl = null;
        let recorderPauseButton = null;
        let recorderStopButton = null;
        let recorderStatusLabel = null;
        let recorderBorder = null;

        const canUseScreenRecorder = () =>
            window.top === window && !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined';

        const getRecorderMimeType = () => {
            if (typeof MediaRecorder.isTypeSupported !== 'function') {
                return '';
            }
            const candidates = [
                'video/webm;codecs=vp9',
                'video/webm;codecs=vp8',
                'video/webm',
                'video/mp4;codecs=avc1',
                'video/mp4'
            ];
            return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
        };

        // Badge/control được đặt NGOÀI vùng ghi để không bị bake vào video thành phẩm.
        const hideRecorderControl = () => {
            recorderControl?.remove();
            recorderControl = null;
            recorderPauseButton = null;
            recorderStopButton = null;
            recorderStatusLabel = null;
        };

        const hideRecorderBorder = () => {
            recorderBorder?.remove();
            recorderBorder = null;
        };

        const showRecorderBorder = (region) => {
            hideRecorderBorder();
            recorderBorder = document.createElement('div');
            recorderBorder.className = 'gesture-screen-record-border';
            recorderBorder.style.left = `${region.left}px`;
            recorderBorder.style.top = `${region.top}px`;
            recorderBorder.style.width = `${region.width}px`;
            recorderBorder.style.height = `${region.height}px`;
            document.documentElement.appendChild(recorderBorder);
        };

        const getRecorderControlPosition = (region) => {
            const width = CONFIG.recordControlSize * 2 + 14 + CONFIG.recordLabelWidth;
            const height = CONFIG.recordControlSize + 8;
            const gap = CONFIG.recordControlGap;
            const centeredLeft = region.left + (region.width - width) / 2;
            if (region.top >= height + gap) {
                return {
                    left: Math.min(window.innerWidth - width, Math.max(0, centeredLeft)),
                    top: region.top - height - gap
                };
            }
            if (window.innerHeight - region.top - region.height >= height + gap) {
                return {
                    left: Math.min(window.innerWidth - width, Math.max(0, centeredLeft)),
                    top: region.top + region.height + gap
                };
            }
            if (window.innerWidth - region.left - region.width >= width + gap) {
                return {
                    left: region.left + region.width + gap,
                    top: Math.min(window.innerHeight - height, Math.max(0, region.top))
                };
            }
            if (region.left >= width + gap) {
                return {
                    left: region.left - width - gap,
                    top: Math.min(window.innerHeight - height, Math.max(0, region.top))
                };
            }
            return {
                left: Math.min(window.innerWidth - width, Math.max(0, centeredLeft)),
                top: 0
            };
        };

        const syncRecorderPauseButton = () => {
            if (!recorderPauseButton || !recorder) {
                return;
            }
            const paused = recorder.state === 'paused';
            recorderPauseButton.classList.toggle('is-paused', paused);
            recorderPauseButton.title = paused ? 'Tiếp tục ghi hình' : 'Tạm dừng ghi hình';
            recorderPauseButton.setAttribute('aria-label', paused ? 'Tiếp tục ghi hình' : 'Tạm dừng ghi hình');
            if (recorderStatusLabel) {
                recorderStatusLabel.textContent = paused ? 'Tạm dừng · F8 dừng' : 'Đang ghi · F8 dừng';
            }
        };

        const showRecorderControl = (region) => {
            hideRecorderControl();
            const position = getRecorderControlPosition(region);
            recorderControl = document.createElement('div');
            recorderControl.className = 'gesture-screen-record-control';
            recorderControl.style.left = `${position.left}px`;
            recorderControl.style.top = `${position.top}px`;

            recorderPauseButton = document.createElement('button');
            recorderPauseButton.type = 'button';
            recorderPauseButton.className = 'gesture-screen-record-button gesture-screen-record-pause';
            recorderStopButton = document.createElement('button');
            recorderStopButton.type = 'button';
            recorderStopButton.className = 'gesture-screen-record-button gesture-screen-record-stop';
            recorderStopButton.title = 'Dừng ghi hình (F8)';
            recorderStopButton.setAttribute('aria-label', 'Dừng ghi hình');

            recorderStatusLabel = document.createElement('span');
            recorderStatusLabel.className = 'gesture-screen-record-label';
            recorderStatusLabel.setAttribute('role', 'status');
            recorderStatusLabel.setAttribute('aria-live', 'polite');

            recorderControl.addEventListener(
                'pointerdown',
                (event) => {
                    // Let buttons keep pointer focus (preventDefault would block it); only
                    // swallow pointerdown elsewhere so the page does not react to it.
                    const target = event.target;
                    const onButton =
                        target === recorderPauseButton || target === recorderStopButton || target?.closest?.('button');
                    if (!onButton) {
                        event.preventDefault();
                    }
                    event.stopPropagation();
                },
                true
            );
            recorderPauseButton.addEventListener(
                'click',
                (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleScreenRecordingPause();
                },
                true
            );
            recorderStopButton.addEventListener(
                'click',
                (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    stopScreenRecording();
                },
                true
            );
            recorderControl.append(recorderStatusLabel, recorderPauseButton, recorderStopButton);
            document.documentElement.appendChild(recorderControl);
            syncRecorderPauseButton();
        };

        const downloadRecording = (blob, mimeType = '') => {
            if (!blob?.size) {
                showRecorderToast('Bản ghi trống, không có nội dung để lưu');
                return;
            }
            const url = URL.createObjectURL(blob);
            try {
                fallbackDownload(url, buildRecordingFilename(mimeType || blob.type));
            } catch (error) {
                console.error('[GestureExtension] Recording download failed', error);
                showRecorderToast('Không thể tải bản ghi');
            } finally {
                // Revoke even when the download threw; keep a long lifetime so a slow
                // large download is not cancelled by an early revoke.
                window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
            }
        };

        const cleanupRecorder = () => {
            recorderStream?.getTracks?.().forEach((track) => {
                try {
                    track.stop();
                } catch {
                    // Track may already be stopped by the browser UI.
                }
            });
            recorderCanvasStream?.getTracks?.().forEach((track) => {
                try {
                    track.stop();
                } catch {
                    // Canvas capture track may already be stopped.
                }
            });
            if (recorderRafId) {
                try {
                    cancelAnimationFrame(recorderRafId);
                } catch {
                    // Ignore if frame callback API unavailable.
                }
                recorderRafId = 0;
            }
            if (recorderRvfcId) {
                try {
                    recorderVideo?.cancelVideoFrameCallback?.(recorderRvfcId);
                } catch {
                    // Video may already be gone.
                }
                recorderRvfcId = 0;
            }
            if (recorderVideo) {
                try {
                    recorderVideo.srcObject = null;
                } catch {
                    // Video element may reject clearing srcObject in unusual environments.
                }
            }
            if (stopFallbackTimer) {
                clearTimeout(stopFallbackTimer);
                stopFallbackTimer = 0;
            }
            startGeneration += 1;
            stoppingRecording = false;
            recorderMimeType = '';
            lastDrawnVideoTime = null;
            recorder = null;
            recorderStream = null;
            recorderCanvasStream = null;
            recorderChunks = [];
            recorderBytes = 0;
            startingRecording = false;
            recorderCanvas = null;
            recorderContext = null;
            recorderVideo = null;
            hideRecorderControl();
            hideRecorderBorder();
            // Khôi phục floating UI chỉ khi chính phiên ghi này đã tạm ẩn nó.
            if (overlaysSuspended) {
                overlaysSuspended = false;
                ctx.restoreFloatingOverlays?.();
            }
        };

        const isInvalidStateError = (error) =>
            error?.name === 'InvalidStateError' || String(error?.message || error || '').includes('InvalidStateError');

        // Single finalize path shared by the MediaRecorder 'stop' event and by
        // stopScreenRecording when stop() is unavailable (already inactive / throws
        // InvalidStateError, so no 'stop' event will fire). Guarded to run once per
        // recording; reset when a new recording starts, not in cleanupRecorder.
        const finalizeRecording = () => {
            if (recorderFinalized) {
                return;
            }
            recorderFinalized = true;
            const blobType = recorderMimeType || 'video/webm';
            let blob = null;
            try {
                blob = new Blob(recorderChunks, { type: blobType });
            } catch (error) {
                console.error('[GestureExtension] Recording blob creation failed', error);
                showRecorderToast('Không thể tạo file ghi hình (thiếu bộ nhớ)');
            } finally {
                cleanupRecorder();
            }
            if (blob) {
                downloadRecording(blob, blobType);
            }
        };

        const stopScreenRecording = () => {
            if (!recorder) {
                cleanupRecorder();
                return;
            }
            // stop() requested already, 'stop' event still pending: cleanup and the
            // download happen only in that handler, otherwise buffered chunks are lost.
            if (stoppingRecording) {
                return;
            }
            if (recorder.state !== 'inactive') {
                stoppingRecording = true;
                try {
                    recorder.requestData();
                } catch {
                    // Some engines throw if no data is currently buffered.
                }
                try {
                    recorder.stop();
                    // Fallback if the engine never emits 'stop' after stopping.
                    if (stopFallbackTimer) clearTimeout(stopFallbackTimer);
                    stopFallbackTimer = setTimeout(() => {
                        stopFallbackTimer = 0;
                        finalizeRecording();
                    }, 3000);
                } catch (error) {
                    if (isInvalidStateError(error)) {
                        // Already inactive: no 'stop' event will follow, so finalize the
                        // buffered chunks here instead of discarding them in cleanup.
                        finalizeRecording();
                    } else {
                        console.error('[GestureExtension] MediaRecorder stop failed', error);
                        cleanupRecorder();
                    }
                }
                return;
            }
            // Recorder already inactive (stop() would throw InvalidStateError and no
            // 'stop' event is guaranteed): finalize buffered chunks like the success
            // path instead of discarding them. The once-guard in finalizeRecording
            // keeps a late 'stop' event from downloading a second time.
            finalizeRecording();
        };

        const toggleScreenRecordingPause = () => {
            if (!recorder || stoppingRecording) {
                return;
            }
            try {
                if (recorder.state === 'recording') {
                    recorder.pause();
                } else if (recorder.state === 'paused') {
                    recorder.resume();
                }
            } catch (error) {
                console.error('[GestureExtension] Screen recording pause/resume failed', error);
            }
            syncRecorderPauseButton();
        };

        const stopStream = (stream) => {
            stream?.getTracks?.().forEach((track) => {
                try {
                    track.stop();
                } catch {
                    // Track may already be stopped by the browser UI.
                }
            });
        };

        const startScreenRecording = async (region, stream) => {
            if (!ctx.isFeatureEnabled() || !canUseScreenRecorder() || recorder || startingRecording) {
                stopStream(stream);
                return;
            }
            if (region.width < CONFIG.minRecordWidth || region.height < CONFIG.minRecordHeight) {
                showRecorderToast(
                    `Vùng ghi hình quá nhỏ (tối thiểu ${CONFIG.minRecordWidth}×${CONFIG.minRecordHeight}px)`
                );
                stopStream(stream);
                return;
            }
            // Flag while the async setup (video.play, canvas) runs: `recorder` is still null
            // then, so a second F8 would otherwise start a parallel recording. Cleared when
            // the recorder starts below and in cleanupRecorder on the error/stop paths.
            startingRecording = true;
            const mimeType = getRecorderMimeType();
            const options = mimeType ? { mimeType } : undefined;
            const tracks = stream.getTracks?.() || [];
            const generation = startGeneration;
            // Abort setup if cleanup ran meanwhile (feature disabled, share ended) or
            // the feature was toggled off while awaiting metadata/play.
            const assertStartActive = () => {
                if (generation !== startGeneration) {
                    throw makeAbortError('Screen recording start cancelled');
                }
                if (ctx.isFeatureEnabled?.() === false) {
                    throw makeAbortError('Screen recording feature disabled');
                }
                if (tracks.some((track) => track.readyState === 'ended')) {
                    throw makeAbortError('Screen share ended');
                }
            };
            // Race an async step against the share ending and a timeout so a dead
            // share cannot leave startingRecording stuck forever.
            const raceTrackEnded = (promise) =>
                new Promise((resolve, reject) => {
                    let settled = false;
                    const finish = (fn, value) => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        tracks.forEach((track) => track.removeEventListener?.('ended', onEnded));
                        fn(value);
                    };
                    const onEnded = () => finish(reject, makeAbortError('Screen share ended'));
                    const timer = setTimeout(() => finish(reject, makeAbortError('Screen recording start timed out')), 5000);
                    tracks.forEach((track) => track.addEventListener?.('ended', onEnded, { once: true }));
                    Promise.resolve(promise).then(
                        (value) => finish(resolve, value),
                        (error) => finish(reject, error)
                    );
                });
            assertStartActive();
            // Listen for the share ending from the start (not only after recorder.start):
            // stopScreenRecording() cleans up/aborts when no recorder exists yet.
            tracks.forEach((track) => track.addEventListener?.('ended', stopScreenRecording, { once: true }));
            recorderStream = stream;
            recorderChunks = [];
            recorderBytes = 0;
            recorderFinalized = false;
            recorderVideo = document.createElement('video');
            recorderVideo.muted = true;
            recorderVideo.playsInline = true;
            recorderVideo.srcObject = stream;
            await raceTrackEnded(
                new Promise((resolve, reject) => {
                    recorderVideo.onloadedmetadata = resolve;
                    recorderVideo.onerror = () => reject(new Error('Cannot load screen recording stream'));
                    if (recorderVideo.readyState >= 1) resolve();
                })
            );
            assertStartActive();
            await raceTrackEnded(recorderVideo.play());
            assertStartActive();
            if (!recorderVideo.videoWidth || !recorderVideo.videoHeight) {
                throw new Error('Screen recording stream has no video frames');
            }

            const videoTrack = (typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks()[0] : null) || tracks[0];
            const displaySurface = videoTrack?.getSettings?.()?.displaySurface;
            const isBrowserSurface = !displaySurface || displaySurface === 'browser';
            let sx;
            let sy;
            let sw;
            let sh;
            if (isBrowserSurface && window.innerWidth && window.innerHeight) {
                const scaleX = recorderVideo.videoWidth / window.innerWidth;
                const scaleY = recorderVideo.videoHeight / window.innerHeight;
                // Clamp the source rect to the video bounds: a region extending past the
                // edge (scrollbars, rounding) would make drawImage throw/sketchy otherwise.
                sx = Math.min(recorderVideo.videoWidth - 1, Math.max(0, Math.round(region.left * scaleX)));
                sy = Math.min(recorderVideo.videoHeight - 1, Math.max(0, Math.round(region.top * scaleY)));
                sw = Math.min(recorderVideo.videoWidth - sx, Math.max(1, Math.round(region.width * scaleX)));
                sh = Math.min(recorderVideo.videoHeight - sy, Math.max(1, Math.round(region.height * scaleY)));
            } else {
                if (displaySurface && displaySurface !== 'browser') {
                    showRecorderToast('Nguồn chia sẻ không phải tab trình duyệt, đang ghi toàn khung hình');
                }
                sx = 0;
                sy = 0;
                sw = recorderVideo.videoWidth;
                sh = recorderVideo.videoHeight;
            }
            const even = (n, max) => {
                const floored = n % 2 === 0 ? n : n - 1;
                if (floored >= 2) return floored;
                return max >= 2 ? 2 : Math.max(1, max);
            };
            sw = even(sw, recorderVideo.videoWidth - sx);
            sh = even(sh, recorderVideo.videoHeight - sy);
            recorderCanvas = document.createElement('canvas');
            recorderCanvas.width = sw;
            recorderCanvas.height = sh;
            recorderContext = recorderCanvas.getContext('2d');
            if (!recorderContext) {
                throw new Error('Canvas 2D context unavailable');
            }

            function scheduleFrame() {
                if (typeof recorderVideo.requestVideoFrameCallback === 'function') {
                    recorderRvfcId = recorderVideo.requestVideoFrameCallback(drawFrame);
                } else {
                    recorderRafId = requestAnimationFrame(drawFrame);
                }
            }
            function drawFrame() {
                recorderRafId = 0;
                recorderRvfcId = 0;
                if (!recorderVideo || !recorderContext || !recorderCanvas) {
                    return;
                }
                if (ctx.isFeatureEnabled?.() === false) {
                    stopScreenRecording();
                    return;
                }
                // Skip paused/stopping frames and frames that did not change, but keep
                // the loop alive so resume/new frames are picked up again.
                const paused = recorder?.state === 'paused' || stoppingRecording;
                if (!paused && recorderVideo.currentTime !== lastDrawnVideoTime) {
                    try {
                        recorderContext.drawImage(
                            recorderVideo,
                            sx,
                            sy,
                            sw,
                            sh,
                            0,
                            0,
                            recorderCanvas.width,
                            recorderCanvas.height
                        );
                        lastDrawnVideoTime = recorderVideo.currentTime;
                    } catch {
                        // Skip a bad frame instead of silently killing the rAF loop.
                    }
                }
                scheduleFrame();
            }
            drawFrame();

            recorderCanvasStream = recorderCanvas.captureStream(30);
            recorder = new MediaRecorder(recorderCanvasStream, options);
            recorderMimeType = recorder.mimeType || mimeType || '';

            recorder.addEventListener('dataavailable', (event) => {
                if (event.data?.size) {
                    recorderChunks.push(event.data);
                    recorderBytes += event.data.size;
                    if (recorderBytes >= MAX_RECORDING_BYTES && recorder?.state !== 'inactive') {
                        showRecorderToast('Bản ghi đã đạt 1 GB, đang dừng và lưu phần đã ghi');
                        stopScreenRecording();
                    }
                }
            });
            const currentRecorder = recorder;
            recorder.addEventListener('error', (event) => {
                if (recorder !== currentRecorder) return;
                console.error('[GestureExtension] MediaRecorder error', event?.error || event);
                cleanupRecorder();
                showRecorderToast('Lỗi ghi hình màn hình, đã dừng ghi');
            });
            recorder.addEventListener('stop', () => finalizeRecording(), { once: true });
            recorder.addEventListener('pause', syncRecorderPauseButton);
            recorder.addEventListener('resume', syncRecorderPauseButton);
            // Track 'ended' listeners were registered at the start of this function, so a
            // share ended during setup is handled too (see raceTrackEnded above).

            // Ẩn nút trigger nổi trong suốt phiên ghi để không xuất hiện trong video.
            // Show UI BEFORE start(): if start() throws, outer cleanup hides it again;
            // showing it after start() left a started recorder to be discarded on error.
            if (!overlaysSuspended) {
                overlaysSuspended = true;
                ctx.suspendFloatingOverlays?.();
            }
            showRecorderBorder(region);
            showRecorderControl(region);
            try {
                recorder.start(1000);
            } catch (error) {
                if (recorder.state !== 'inactive') {
                    // Somehow recording: finalize via the stop handler instead of the
                    // outer cleanup discarding the recorder without stop().
                    stoppingRecording = true;
                    try {
                        recorder.stop();
                    } catch {
                        stoppingRecording = false;
                        throw error;
                    }
                    startingRecording = false;
                    return;
                }
                throw error;
            }
            startingRecording = false;
        };

        const reportStartError = (error) => {
            // Người dùng hủy chọn nguồn thì không báo lỗi.
            if (error?.name !== 'NotAllowedError' && error?.name !== 'AbortError') {
                showRecorderToast('Không thể bắt đầu ghi hình màn hình');
            }
            console.error('[GestureExtension] Screen recording failed', error);
        };

        let requestingStream = false;

        // Xin quyền ghi màn hình NGAY trong lượt phím F8 (getDisplayMedia cần user activation, kéo vùng
        // lâu hơn ~5s sẽ mất). Thanh "đang chia sẻ" của trình duyệt cũng hiện trước khi chọn vùng, nên toạ
        // độ vùng khớp với khung hình ghi được.
        const startRecordRegionMode = async () => {
            if (
                !ctx.isFeatureEnabled() ||
                !canUseScreenRecorder() ||
                recorder ||
                startingRecording ||
                requestingStream ||
                regionCapture.isRegionModeActive()
            ) {
                return;
            }
            requestingStream = true;
            const requestGeneration = startGeneration;
            let stream;
            try {
                stream = await navigator.mediaDevices.getDisplayMedia({
                    video: {
                        displaySurface: 'browser',
                        frameRate: 30
                    },
                    preferCurrentTab: true,
                    audio: false
                });
            } catch (error) {
                reportStartError(error);
                return;
            } finally {
                requestingStream = false;
            }
            if (requestGeneration !== startGeneration || !ctx.isFeatureEnabled()) {
                stopStream(stream);
                return;
            }
            const started = regionCapture.startRegionMode({
                hintText: 'Giữ chuột trái và kéo để chọn vùng ghi hình',
                onComplete: (region) => {
                    startScreenRecording(region, stream).catch((error) => {
                        stopStream(stream);
                        cleanupRecorder();
                        reportStartError(error);
                    });
                },
                onCancel: () => stopStream(stream)
            });
            if (!started) stopStream(stream);
        };

        const toggleScreenRecording = () => {
            if (recorder) {
                stopScreenRecording();
                return;
            }
            startRecordRegionMode();
        };

        const isRecording = () => !!recorder;

        const forceStopScreenRecording = () => {
            if (!recorder) {
                cleanupRecorder();
                return;
            }
            try {
                if (recorder.state !== 'inactive') {
                    recorder.requestData?.();
                    recorder.stop?.();
                }
            } catch {
                // Fall through to synchronous finalize.
            }
            finalizeRecording();
        };

        return {
            toggleScreenRecording,
            stopScreenRecording,
            forceStopScreenRecording,
            canUseScreenRecorder,
            isRecording
        };
    };
})();
