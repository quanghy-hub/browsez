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

        // Chunks accumulate in RAM until stop, so cap the total and finalize a partial
        // recording instead of letting a long record OOM the tab.
        const MAX_RECORDING_BYTES = 1024 * 1024 * 1024;
        let recorderCanvas = null;
        let recorderContext = null;
        let recorderVideo = null;
        let recorderFrameId = 0;
        let recorderControl = null;
        let recorderPauseButton = null;
        let recorderStopButton = null;
        let recorderStatusLabel = null;
        let recorderBorder = null;

        const canUseScreenRecorder = () =>
            window.top === window && !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined';

        const getRecorderMimeType = () => {
            const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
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

            recorderControl.addEventListener(
                'pointerdown',
                (event) => {
                    event.preventDefault();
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

        const downloadRecording = (blob) => {
            if (!blob?.size) {
                showRecorderToast('Bản ghi trống, không có nội dung để lưu');
                return;
            }
            const url = URL.createObjectURL(blob);
            fallbackDownload(url, buildRecordingFilename());
            window.setTimeout(() => URL.revokeObjectURL(url), 30000);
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
            if (recorderFrameId) {
                cancelAnimationFrame(recorderFrameId);
            }
            recorder = null;
            recorderStream = null;
            recorderCanvasStream = null;
            recorderChunks = [];
            recorderBytes = 0;
            startingRecording = false;
            recorderCanvas = null;
            recorderContext = null;
            recorderVideo = null;
            recorderFrameId = 0;
            hideRecorderControl();
            hideRecorderBorder();
            // Khôi phục floating UI đã ẩn trong lúc ghi hình.
            ctx.restoreFloatingOverlays?.();
        };

        const stopScreenRecording = () => {
            if (!recorder) {
                cleanupRecorder();
                return;
            }
            if (recorder.state !== 'inactive') {
                try {
                    recorder.requestData();
                } catch {
                    // Some engines throw if no data is currently buffered.
                }
                recorder.stop();
                return;
            }
            cleanupRecorder();
        };

        const toggleScreenRecordingPause = () => {
            if (!recorder) {
                return;
            }
            if (recorder.state === 'recording') {
                recorder.pause();
            } else if (recorder.state === 'paused') {
                recorder.resume();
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
                stopStream(stream);
                return;
            }
            // Flag while the async setup (video.play, canvas) runs: `recorder` is still null
            // then, so a second F8 would otherwise start a parallel recording. Cleared when
            // the recorder starts below and in cleanupRecorder on the error/stop paths.
            startingRecording = true;
            const mimeType = getRecorderMimeType();
            const options = mimeType ? { mimeType } : undefined;
            recorderStream = stream;
            recorderChunks = [];
            recorderBytes = 0;
            recorderVideo = document.createElement('video');
            recorderVideo.muted = true;
            recorderVideo.playsInline = true;
            recorderVideo.srcObject = stream;
            await new Promise((resolve, reject) => {
                recorderVideo.onloadedmetadata = resolve;
                recorderVideo.onerror = () => reject(new Error('Cannot load screen recording stream'));
            });
            await recorderVideo.play();

            const scaleX = recorderVideo.videoWidth / window.innerWidth;
            const scaleY = recorderVideo.videoHeight / window.innerHeight;
            const sx = Math.round(region.left * scaleX);
            const sy = Math.round(region.top * scaleY);
            const sw = Math.max(1, Math.round(region.width * scaleX));
            const sh = Math.max(1, Math.round(region.height * scaleY));
            recorderCanvas = document.createElement('canvas');
            recorderCanvas.width = sw;
            recorderCanvas.height = sh;
            recorderContext = recorderCanvas.getContext('2d');
            if (!recorderContext) {
                throw new Error('Canvas 2D context unavailable');
            }

            const drawFrame = () => {
                if (!recorderVideo || !recorderContext || !recorderCanvas) {
                    return;
                }
                recorderContext.drawImage(recorderVideo, sx, sy, sw, sh, 0, 0, recorderCanvas.width, recorderCanvas.height);
                recorderFrameId = requestAnimationFrame(drawFrame);
            };
            drawFrame();

            recorderCanvasStream = recorderCanvas.captureStream(30);
            recorder = new MediaRecorder(recorderCanvasStream, options);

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
            recorder.addEventListener(
                'stop',
                () => {
                    const blob = new Blob(recorderChunks, { type: mimeType || 'video/webm' });
                    cleanupRecorder();
                    downloadRecording(blob);
                },
                { once: true }
            );
            recorder.addEventListener('pause', syncRecorderPauseButton);
            recorder.addEventListener('resume', syncRecorderPauseButton);
            stream.getTracks().forEach((track) => {
                track.addEventListener('ended', stopScreenRecording, { once: true });
            });

            // Ẩn nút trigger nổi trong suốt phiên ghi để không xuất hiện trong video.
            ctx.suspendFloatingOverlays?.();
            recorder.start(1000);
            startingRecording = false;
            showRecorderBorder(region);
            showRecorderControl(region);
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

        return {
            toggleScreenRecording,
            stopScreenRecording,
            canUseScreenRecorder,
            isRecording
        };
    };
})();
