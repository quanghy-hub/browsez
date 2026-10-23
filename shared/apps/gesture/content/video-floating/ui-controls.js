(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { FIT_MODES, FIT_ICONS, ZOOM_LEVELS, ZOOM_ICONS, FVP_IFRAME_BRIDGE } = videoFloating;

    videoFloating.createUiControls = (ctx, deps) => {
        const { $, el, formatTime, getFullscreenEl, postToFloatedIframe } = deps;
        const { sanitizeQualityLevels, postToPageWorld: postPageBridgeMessage } = videoFloating.core.utils;
        const getPausedState = () => (ctx.floatedIframe ? !!ctx.iframePlaybackState.paused : !!(ctx.curVid?.paused ?? true));
        const requestIframeState = () => {
            if (!ctx.floatedIframe) return;
            postToFloatedIframe({ command: 'get-state' });
        };

        const updateVolUI = () => {
            const btn = $('fvp-vol-btn');
            if (!btn) return;
            const volume = ctx.floatedIframe
                ? ctx.iframePlaybackState.muted
                    ? 0
                    : ctx.iframePlaybackState.volume
                : ctx.curVid
                  ? ctx.curVid.muted
                      ? 0
                      : ctx.curVid.volume
                  : 1;
            btn.textContent = volume === 0 ? '🔇' : volume < 0.5 ? '🔉' : '🔊';
        };

        const updateSpeedUI = () => {
            const speedBtn = $('fvp-speed');
            if (!speedBtn) return;
            const rate = ctx.floatedIframe ? ctx.iframePlaybackState.playbackRate || 1 : ctx.curVid?.playbackRate || 1;
            speedBtn.textContent = `${Number(rate).toFixed(1)}x`;
        };

        const updatePlaybackOverlayUI = () => {
            const button = $('fvp-center-play');
            if (!button) return;
            const hasActiveMedia = !!(ctx.floatedIframe || ctx.curVid);
            if (!hasActiveMedia) {
                button.hidden = true;
                return;
            }
            const paused = getPausedState();
            button.textContent = '⏸';
            button.setAttribute('aria-label', paused ? 'Resume video' : 'Pause video');
            button.hidden = !paused;
        };

        const togglePlayback = () => {
            if (ctx.floatedIframe) {
                const paused = getPausedState();
                ctx.iframePlaybackState.paused = !paused;
                updatePlaybackOverlayUI();
                postToFloatedIframe({ command: paused ? 'play' : 'pause' });
                setTimeout(requestIframeState, 80);
                return;
            }
            if (!ctx.curVid) return;
            if (ctx.curVid.paused) ctx.curVid.play().catch(() => {});
            else ctx.curVid.pause();
        };

        const applyFloatedIframeLayout = () => {
            const iframe = ctx.floatedIframe;
            if (!iframe) return;
            const zoom = ZOOM_LEVELS[ctx.iframePlaybackState.zoomIdx] || 1;
            const angle = (ctx.iframePlaybackState.rotationAngle || 0) % 360;
            const mode = FIT_MODES[ctx.iframePlaybackState.fitIdx] || FIT_MODES[0];
            // Outer frame owns presentation; keep it filling wrapper and letterbox via object-fit.
            iframe.style.position = 'absolute';
            iframe.style.width = '100%';
            iframe.style.height = '100%';
            iframe.style.left = '0';
            iframe.style.top = '0';
            iframe.style.objectFit = mode;
            iframe.style.objectPosition = 'center center';
            iframe.style.transformOrigin = 'center center';
            const transforms = [];
            if (angle) transforms.push(`rotate(${angle}deg)`);
            if (zoom !== 1) transforms.push(`scale(${zoom})`);
            iframe.style.transform = transforms.join(' ');
        };

        const syncFloatedIframeUI = () => {
            const seek = $('fvp-seek');
            const duration = ctx.iframePlaybackState.duration || 0;
            const current = ctx.iframePlaybackState.currentTime || 0;
            if (ctx.state.isSeeking && ctx.state.seekPreviewRatio !== null) {
                // While dragging seek, keep the local preview stable and ignore iframe polling updates.
                deps.renderSeekPreview(ctx.state.seekPreviewRatio);
            } else {
                if (seek && duration > 0) seek.value = (current / duration) * 10000;
                const td = $('fvp-time-display');
                if (td) td.textContent = `${formatTime(current)}/${formatTime(duration)}`;
            }
            const buffer = $('fvp-buffer');
            if (buffer) buffer.style.width = duration > 0 ? `${(ctx.iframePlaybackState.bufferedEnd / duration) * 100}%` : '0%';
            updateVolUI();
            updateSpeedUI();
            updatePlaybackOverlayUI();
            const fit = $('fvp-fit');
            if (fit) fit.textContent = FIT_ICONS[ctx.iframePlaybackState.fitIdx] || FIT_ICONS[0];
            const zoom = $('fvp-zoom');
            if (zoom) zoom.textContent = ZOOM_ICONS[ctx.iframePlaybackState.zoomIdx] || ZOOM_ICONS[0];
            const rotate = $('fvp-rotate');
            if (rotate) rotate.style.transform = `rotate(${ctx.iframePlaybackState.rotationAngle || 0}deg)`;
            if (ctx.floatedIframe) {
                applyFloatedIframeLayout();
            }
        };

        const bindButtons = () => {
            $('fvp-close').onclick = deps.restore;
            $('fvp-center-play').onclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                togglePlayback();
            };
            $('fvp-vol-btn').onclick = () => {
                if (ctx.floatedIframe) postToFloatedIframe({ command: 'toggle-mute' });
                else if (ctx.curVid) {
                    ctx.curVid.muted = !ctx.curVid.muted;
                    updateVolUI();
                }
            };
            $('fvp-fit').onclick = () => {
                if (ctx.floatedIframe) {
                    // Outer iframe is the single source of truth for presentation;
                    // never forward these to the inner agent or the two will fight.
                    ctx.iframePlaybackState.fitIdx = (ctx.iframePlaybackState.fitIdx + 1) % FIT_MODES.length;
                    applyFloatedIframeLayout();
                    syncFloatedIframeUI();
                } else {
                    ctx.fitIdx = (ctx.fitIdx + 1) % FIT_MODES.length;
                    if (ctx.curVid) ctx.curVid.style.objectFit = FIT_MODES[ctx.fitIdx];
                    $('fvp-fit').textContent = FIT_ICONS[ctx.fitIdx];
                }
            };
            $('fvp-zoom').onclick = () => {
                if (ctx.floatedIframe) {
                    ctx.iframePlaybackState.zoomIdx = (ctx.iframePlaybackState.zoomIdx + 1) % ZOOM_LEVELS.length;
                    applyFloatedIframeLayout();
                    syncFloatedIframeUI();
                } else if (ctx.curVid) {
                    ctx.zoomIdx = (ctx.zoomIdx + 1) % ZOOM_LEVELS.length;
                    deps.applyTransform();
                    $('fvp-zoom').textContent = ZOOM_ICONS[ctx.zoomIdx];
                }
            };
            $('fvp-rotate').onclick = () => {
                if (ctx.floatedIframe) {
                    ctx.iframePlaybackState.rotationAngle = (ctx.iframePlaybackState.rotationAngle + 90) % 360;
                    applyFloatedIframeLayout();
                    syncFloatedIframeUI();
                } else if (ctx.curVid) {
                    ctx.rotationAngle = (ctx.rotationAngle + 90) % 360;
                    deps.applyTransform();
                    $('fvp-rotate').style.transform = `rotate(${ctx.rotationAngle}deg)`;
                }
            };
            $('fvp-full').onclick = () => {
                const fs = getFullscreenEl();
                if (!fs) ctx.box.requestFullscreen?.() || ctx.box.webkitRequestFullscreen?.();
                else document.exitFullscreen?.() || document.webkitExitFullscreen?.();
            };

            $('fvp-speed').onclick = () => {
                const popup = $('fvp-speed-popup');
                if (popup.style.display === 'flex') {
                    popup.style.display = 'none';
                    return;
                }
                const currentSpeed = ctx.floatedIframe ? ctx.iframePlaybackState.playbackRate || 1 : ctx.curVid?.playbackRate || 1;

                const slider = $('fvp-speed-slider');
                const valDisplay = $('fvp-speed-value');
                if (slider) slider.value = currentSpeed;
                if (valDisplay) valDisplay.textContent = `${Number(currentSpeed).toFixed(1)}x`;

                popup.style.display = 'flex';
                $('fvp-res-popup').style.display = 'none';
            };

            const speedSlider = $('fvp-speed-slider');
            if (speedSlider) {
                speedSlider.oninput = (e) => {
                    const speed = Number(e.target.value) || 1;
                    const valDisplay = $('fvp-speed-value');
                    if (valDisplay) valDisplay.textContent = `${speed.toFixed(1)}x`;
                    $('fvp-speed').textContent = `${speed.toFixed(1)}x`;

                    if (ctx.floatedIframe) postToFloatedIframe({ command: 'set-speed', rate: speed });
                    else if (ctx.curVid) {
                        ctx.curVid.playbackRate = speed;
                    }
                };
            }

            $('fvp-res').onclick = () => {
                const popup = $('fvp-res-popup');
                if (popup.style.display === 'flex') popup.style.display = 'none';
                else if (ctx.floatedIframe) postToFloatedIframe({ command: 'get-quality' });
                else postPageBridgeMessage({ type: 'fvp-page-get-quality' });
            };
        };

        const bindQualityEvents = () => {
            const closePopup = () => {
                const popup = $('fvp-res-popup');
                if (popup) popup.style.display = 'none';
            };

            const renderQualityLevels = (levels, fromIframe) => {
                const popup = $('fvp-res-popup');
                if (!popup) return;
                const safeLevels = sanitizeQualityLevels(levels);
                popup.replaceChildren();
                safeLevels.forEach((level) => {
                    const item = el('div', `fvp-res-item${level.active ? ' active' : ''}`, level.label);
                    item.onclick = (ev) => {
                        ev.stopPropagation();
                        if (fromIframe && ctx.floatedIframe) postToFloatedIframe({ command: 'set-quality', item: level });
                        else postPageBridgeMessage({ type: 'fvp-page-set-quality', item: level });
                        closePopup();
                    };
                    popup.appendChild(item);
                });
                popup.style.display = 'flex';
            };

            const onWindowMessage = (event) => {
                const data = event?.data;
                if (!data || typeof data !== 'object') return;
                // Page-world results must come from this window AND carry the bridge marker;
                // iframe results must come from the iframe we floated. Anything else (ads,
                // openers, sibling frames) is ignored.
                if (data.type === 'fvp-page-quality-result') {
                    if (event.source !== window || data.source !== FVP_IFRAME_BRIDGE) return;
                    if (ctx.floatedIframe) return;
                    renderQualityLevels(data.detail, false);
                    return;
                }
                if (data.type === 'fvp-iframe-quality-result' && ctx.floatedIframe?.contentWindow === event.source) {
                    renderQualityLevels(data.detail, true);
                }
            };
            const onPointerDownOutside = (event) => {
                const target = event.target instanceof Element ? event.target : null;

                const resPopup = $('fvp-res-popup');
                const resButton = $('fvp-res');
                if (resPopup && resPopup.style.display === 'flex') {
                    if (!target || (!resPopup.contains(target) && !resButton?.contains(target))) {
                        closePopup();
                    }
                }

                const speedPopup = $('fvp-speed-popup');
                const speedButton = $('fvp-speed');
                if (speedPopup && speedPopup.style.display === 'flex') {
                    if (!target || (!speedPopup.contains(target) && !speedButton?.contains(target))) {
                        speedPopup.style.display = 'none';
                    }
                }
            };
            window.addEventListener('message', onWindowMessage);
            document.addEventListener('pointerdown', onPointerDownOutside, true);
            return () => {
                window.removeEventListener('message', onWindowMessage);
                document.removeEventListener('pointerdown', onPointerDownOutside, true);
            };
        };

        return {
            updateVolUI,
            updateSpeedUI,
            togglePlayback,
            updatePlaybackOverlayUI,
            syncFloatedIframeUI,
            bindButtons,
            bindQualityEvents
        };
    };
})();
