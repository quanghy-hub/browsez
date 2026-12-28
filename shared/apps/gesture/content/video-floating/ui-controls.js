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
            else {
                // Stamp user-initiated pauses so auto-sync does not read them as a feed handoff.
                ctx.state.lastUserPauseAt = performance.now();
                ctx.curVid.pause();
            }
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
            const finiteDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
            if (seek && finiteDuration > 0) seek.value = Math.max(0, Math.min(10000, (current / finiteDuration) * 10000));
            else if (seek) seek.value = 0;
            const td = $('fvp-time-display');
            // Live (Infinity) reads LIVE instead of a misleading 0:00 total.
            if (td) td.textContent = `${formatTime(current)}/${duration === Infinity ? 'LIVE' : formatTime(finiteDuration)}`;
        }
        const buffer = $('fvp-buffer');
        if (buffer) {
            const pct = duration > 0 ? Math.max(0, Math.min(100, (ctx.iframePlaybackState.bufferedEnd / duration) * 100)) : 0;
            buffer.style.width = `${pct}%`;
        }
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
            const closeBtn = $('fvp-close');
            if (closeBtn) closeBtn.onclick = deps.restore;
            const centerPlay = $('fvp-center-play');
            if (centerPlay) {
                centerPlay.onclick = (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    togglePlayback();
                };
            }
            const volBtn = $('fvp-vol-btn');
            if (volBtn) {
                volBtn.onclick = () => {
                    if (ctx.floatedIframe) {
                        ctx.iframePlaybackState.muted = !ctx.iframePlaybackState.muted;
                        updateVolUI();
                        postToFloatedIframe({ command: 'toggle-mute' });
                        setTimeout(requestIframeState, 80);
                    } else if (ctx.curVid) {
                        ctx.curVid.muted = !ctx.curVid.muted;
                        updateVolUI();
                    }
                };
            }
            const fitBtn = $('fvp-fit');
            if (fitBtn) {
                fitBtn.onclick = () => {
                    if (ctx.floatedIframe) {
                        // Outer iframe is the single source of truth for presentation;
                        // never forward these to the inner agent or the two will fight.
                        ctx.iframePlaybackState.fitIdx = (ctx.iframePlaybackState.fitIdx + 1) % FIT_MODES.length;
                        syncFloatedIframeUI();
                    } else {
                        ctx.fitIdx = (ctx.fitIdx + 1) % FIT_MODES.length;
                        deps.applyTransform();
                        fitBtn.textContent = FIT_ICONS[ctx.fitIdx];
                    }
                };
            }
            const zoomBtn = $('fvp-zoom');
            if (zoomBtn) {
                zoomBtn.onclick = () => {
                    if (ctx.floatedIframe) {
                        ctx.iframePlaybackState.zoomIdx = (ctx.iframePlaybackState.zoomIdx + 1) % ZOOM_LEVELS.length;
                        syncFloatedIframeUI();
                    } else if (ctx.curVid) {
                        ctx.zoomIdx = (ctx.zoomIdx + 1) % ZOOM_LEVELS.length;
                        deps.applyTransform();
                        zoomBtn.textContent = ZOOM_ICONS[ctx.zoomIdx];
                    }
                };
            }
            const rotateBtn = $('fvp-rotate');
            if (rotateBtn) {
                rotateBtn.onclick = () => {
                    if (ctx.floatedIframe) {
                        ctx.iframePlaybackState.rotationAngle = (ctx.iframePlaybackState.rotationAngle + 90) % 360;
                        syncFloatedIframeUI();
                    } else if (ctx.curVid) {
                        ctx.rotationAngle = (ctx.rotationAngle + 90) % 360;
                        deps.applyTransform();
                        rotateBtn.style.transform = `rotate(${ctx.rotationAngle}deg)`;
                    }
                };
            }
            const fullBtn = $('fvp-full');
            if (fullBtn) {
                fullBtn.onclick = () => {
                    const request = getFullscreenEl()
                        ? (document.exitFullscreen?.() ?? document.webkitExitFullscreen?.())
                        : (ctx.box.requestFullscreen?.() ?? ctx.box.webkitRequestFullscreen?.());
                    request?.catch?.(() => {
                        // Denied (no user activation, or blocked by the page's permissions policy).
                    });
                };
            }

            const speedBtn = $('fvp-speed');
            if (speedBtn) {
                speedBtn.onclick = () => {
                    const popup = $('fvp-speed-popup');
                    if (!popup) return;
                    if (popup.style.display === 'flex') {
                        popup.style.display = 'none';
                        speedBtn.setAttribute?.('aria-expanded', 'false');
                        return;
                    }
                    const currentSpeed = ctx.floatedIframe ? ctx.iframePlaybackState.playbackRate || 1 : ctx.curVid?.playbackRate || 1;

                    const slider = $('fvp-speed-slider');
                    const valDisplay = $('fvp-speed-value');
                    if (slider) slider.value = currentSpeed;
                    if (valDisplay) valDisplay.textContent = `${Number(currentSpeed).toFixed(1)}x`;

                    popup.style.display = 'flex';
                    speedBtn.setAttribute?.('aria-expanded', 'true');
                    closeQualityPopup();
                };
            }

            const speedSlider = $('fvp-speed-slider');
            if (speedSlider) {
                speedSlider.oninput = (e) => {
                    const speed = Number(e.target.value) || 1;
                    const valDisplay = $('fvp-speed-value');
                    if (valDisplay) valDisplay.textContent = `${speed.toFixed(1)}x`;
                    const sp = $('fvp-speed');
                    if (sp) sp.textContent = `${speed.toFixed(1)}x`;

                    if (ctx.floatedIframe) postToFloatedIframe({ command: 'set-speed', rate: speed });
                    else if (ctx.curVid) {
                        ctx.curVid.playbackRate = speed;
                    }
                };
            }

            const resBtn = $('fvp-res');
            if (resBtn) {
                resBtn.onclick = () => {
                    const popup = $('fvp-res-popup');
                    if (!popup) return;
                    if (popup.style.display === 'flex') {
                        closeQualityPopup();
                        return;
                    }
                    closeSpeedPopup();
                    if (ctx.floatedIframe) postToFloatedIframe({ command: 'get-quality' });
                    else postPageBridgeMessage({ type: 'fvp-page-get-quality' });
                };
            }
        };

        const closeSpeedPopup = () => {
            const popup = $('fvp-speed-popup');
            if (popup) popup.style.display = 'none';
            $('fvp-speed')?.setAttribute?.('aria-expanded', 'false');
        };

        const closeQualityPopup = () => {
            const popup = $('fvp-res-popup');
            if (popup) popup.style.display = 'none';
            $('fvp-res')?.setAttribute?.('aria-expanded', 'false');
        };

        const renderQualityLevels = (levels, fromIframe) => {
            const popup = $('fvp-res-popup');
            if (!popup) return;
            closeSpeedPopup();
            const safeLevels = sanitizeQualityLevels(levels);
            popup.replaceChildren();
            if (!safeLevels.length) {
                const empty = el('div', 'fvp-res-item', 'No quality options');
                empty.style.opacity = '0.6';
                popup.appendChild(empty);
            } else {
                safeLevels.forEach((level) => {
                    const item = el('button', `fvp-res-item${level.active ? ' active' : ''}`, level.label);
                    item.type = 'button';
                    item.setAttribute?.('aria-pressed', level.active ? 'true' : 'false');
                    item.onclick = (ev) => {
                        ev.stopPropagation();
                        if (fromIframe && ctx.floatedIframe) postToFloatedIframe({ command: 'set-quality', item: level });
                        else postPageBridgeMessage({ type: 'fvp-page-set-quality', item: level });
                        closeQualityPopup();
                    };
                    popup.appendChild(item);
                });
            }
            popup.style.display = 'flex';
            $('fvp-res')?.setAttribute?.('aria-expanded', 'true');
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
                        closeSpeedPopup();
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
                if (
                    active?.closest?.('input, select, textarea, [contenteditable]') &&
                    active !== $('fvp-seek') &&
                    active !== $('fvp-speed-slider')
                ) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                // Dismiss an open popup before closing the entire floating player.
                const resPopup = $('fvp-res-popup');
                const speedPopup = $('fvp-speed-popup');
                if (resPopup?.style.display === 'flex' || speedPopup?.style.display === 'flex') {
                    closeQualityPopup();
                    closeSpeedPopup();
                    return;
                }
                deps.restore();
            };
            const onWindowResize = () => {
                if (!ctx.box || ctx.box.style.display === 'none' || getFullscreenEl()) return;
                deps.applyBoxLayout?.({
                    left: ctx.box.style.left,
                    top: ctx.box.style.top,
                    width: ctx.box.style.width,
                    height: ctx.box.style.height,
                    borderRadius: ctx.box.style.borderRadius
                });
                if (ctx.floatedIframe) applyFloatedIframeLayout();
            };
            // Resize while fullscreen is skipped above; re-normalize the box when fullscreen exits
            // so stale inline layout cannot overflow the restored viewport.
            const onFullscreenChange = () => {
                if (!getFullscreenEl()) onWindowResize();
            };
            document.addEventListener('keydown', onKeyDown, true);
            document.addEventListener('fullscreenchange', onFullscreenChange);
            document.addEventListener('webkitfullscreenchange', onFullscreenChange);
            window.addEventListener('resize', onWindowResize);
            window.addEventListener('orientationchange', onWindowResize);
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
                document.removeEventListener('fullscreenchange', onFullscreenChange);
                document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
                window.removeEventListener('resize', onWindowResize);
                window.removeEventListener('orientationchange', onWindowResize);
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
