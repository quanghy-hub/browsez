(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { FIT_MODES, FIT_ICONS, ZOOM_LEVELS, ZOOM_ICONS, FVP_IFRAME_BRIDGE } = videoFloating;

    videoFloating.createUiControls = (ctx, deps) => {
        const { $, el, formatTime, getFullscreenEl, postToFloatedIframe } = deps;
        const {
            sanitizeQualityLevels,
            postToPageWorld: postPageBridgeMessage,
            buildMediaTransform,
            isSidewaysAngle
        } = videoFloating.core.utils;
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
            // Paused → show the play glyph, because the action is play (label "Resume video").
            button.textContent = paused ? '▶' : '⏸';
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

        // The agent letterboxes the player's video inside the frame (contain); object-fit does nothing on
        // an iframe. Cover and fill are reproduced from outside by scaling the whole frame, using the video
        // size the agent reports. Returns [scaleX, scaleY] for a frame box of boxW x boxH.
        const getIframeFitScale = (mode, boxW, boxH) => {
            const { videoWidth, videoHeight } = ctx.iframePlaybackState;
            if (mode === 'contain' || !(videoWidth > 0) || !(videoHeight > 0) || !(boxW > 0) || !(boxH > 0)) return [1, 1];
            const ratio = videoWidth / videoHeight;
            const shownW = Math.min(boxW, boxH * ratio);
            const shownH = shownW / ratio;
            const scaleX = boxW / shownW;
            const scaleY = boxH / shownH;
            if (mode === 'cover') {
                const scale = Math.max(scaleX, scaleY);
                return [scale, scale];
            }
            return [scaleX, scaleY];
        };

        const applyFloatedIframeLayout = () => {
            const iframe = ctx.floatedIframe;
            if (!iframe) return;
            const zoom = ZOOM_LEVELS[ctx.iframePlaybackState.zoomIdx] || 1;
            const angle = (ctx.iframePlaybackState.rotationAngle || 0) % 360;
            const mode = FIT_MODES[ctx.iframePlaybackState.fitIdx] || FIT_MODES[0];
            const sideways = isSidewaysAngle(angle);
            // Outer frame owns presentation: the frame fills the wrapper (sides swapped when sideways).
            iframe.style.position = 'absolute';
            iframe.style.width = '100%';
            iframe.style.height = '100%';
            iframe.style.left = '0';
            iframe.style.top = '0';
            iframe.style.transformOrigin = 'center center';
            iframe.classList.toggle('fvp-rotated-side', sideways);
            const wrapperRect = $('fvp-wrapper')?.getBoundingClientRect?.();
            const boxW = sideways ? wrapperRect?.height : wrapperRect?.width;
            const boxH = sideways ? wrapperRect?.width : wrapperRect?.height;
            const [scaleX, scaleY] = getIframeFitScale(mode, boxW, boxH);
            iframe.style.transform = buildMediaTransform({ angle, zoom, scaleX, scaleY });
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
                const request = getFullscreenEl()
                    ? (document.exitFullscreen?.() ?? document.webkitExitFullscreen?.())
                    : (ctx.box.requestFullscreen?.() ?? ctx.box.webkitRequestFullscreen?.());
                request?.catch?.(() => {
                    // Denied (no user activation, or blocked by the page's permissions policy).
                });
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

        const closeQualityPopup = () => {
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
                    closeQualityPopup();
                };
                popup.appendChild(item);
            });
            popup.style.display = 'flex';
        };

        // Levels from the floated player's agent, delivered over the extension channel by the controller.
        const showIframeQuality = (levels) => {
            if (ctx.floatedIframe) renderQualityLevels(levels, true);
        };

        const bindQualityEvents = () => {
            const onWindowMessage = (event) => {
                const data = event?.data;
                if (!data || typeof data !== 'object' || data.type !== 'fvp-page-quality-result') return;
                // Page-world results must come from this window AND carry the bridge marker; anything else
                // (ads, openers, sibling frames) is ignored.
                if (event.source !== window || data.source !== FVP_IFRAME_BRIDGE || ctx.floatedIframe) return;
                renderQualityLevels(data.detail, false);
            };
            const onPointerDownOutside = (event) => {
                const target = event.target instanceof Element ? event.target : null;

                const resPopup = $('fvp-res-popup');
                const resButton = $('fvp-res');
                if (resPopup && resPopup.style.display === 'flex') {
                    if (!target || (!resPopup.contains(target) && !resButton?.contains(target))) {
                        closeQualityPopup();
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

        // Escape closes the floating player while it has focus or the pointer (never a page's own dialog),
        // and a resized box re-fits a floated iframe whose fit/rotation depends on the box size.
        const bindKeyboardAndResize = () => {
            const onKeyDown = (event) => {
                if (event.key !== 'Escape' || !ctx.box || ctx.box.style.display === 'none' || getFullscreenEl()) return;
                const active = document.activeElement;
                if (!ctx.box.contains(active) && !ctx.box.matches?.(':hover')) return;
                if (active?.closest?.('input, select, textarea, [contenteditable]') && active !== $('fvp-seek')) return;
                event.preventDefault();
                event.stopPropagation();
                deps.restore();
            };
            document.addEventListener('keydown', onKeyDown, true);
            let observer = null;
            const wrapper = $('fvp-wrapper');
            if (typeof ResizeObserver === 'function' && wrapper) {
                observer = new ResizeObserver(() => {
                    if (ctx.floatedIframe) applyFloatedIframeLayout();
                });
                observer.observe(wrapper);
            }
            return () => {
                document.removeEventListener('keydown', onKeyDown, true);
                observer?.disconnect();
            };
        };

        return {
            updateVolUI,
            updateSpeedUI,
            togglePlayback,
            updatePlaybackOverlayUI,
            syncFloatedIframeUI,
            showIframeQuality,
            bindButtons,
            bindQualityEvents,
            bindKeyboardAndResize
        };
    };
})();
