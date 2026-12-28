(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.ui = videoFloating.ui || {};

    videoFloating.ui.createShell = (ctx) => {
        const { elHtml, $ } = videoFloating.core.utils;
        const floating = ext?.shared?.floatingCore;
        const config = videoFloating.core.config;

        const resetIdle = () => {
            if (ctx.iconRef) ctx.iconRef.setOpacity(1);
            const panel = $('fvp-left-panel');
            if (panel) panel.style.opacity = '1';
            clearTimeout(ctx.state.idleTimer);
            ctx.state.idleTimer = setTimeout(() => {
                if (ctx.iconRef && (!ctx.menuRef?.element || ctx.menuRef.element.hidden || ctx.menuRef.element.style.display === 'none')) {
                    ctx.iconRef.setOpacity(0.4);
                }
                const p = $('fvp-left-panel');
                if (p) p.style.opacity = '';
            }, 3000);
        };

        const ensureInitialized = (menuVideoIcon) => {
            if (ctx.box) {
                // The host page can wipe its body children mid-session; re-attach the detached
                // shell nodes instead of floating media into an invisible detached subtree.
                const root = document.body || document.documentElement;
                if (root) {
                    if (!ctx.box.isConnected) root.appendChild(ctx.box);
                    if (ctx.iconRef?.element && !ctx.iconRef.element.isConnected) root.appendChild(ctx.iconRef.element);
                    if (ctx.menuRef?.element && !ctx.menuRef.element.isConnected) root.appendChild(ctx.menuRef.element);
                }
                return;
            }

            ctx.iconRef = floating.createTriggerElement({
                className: 'fvp-idle',
                htmlContent: menuVideoIcon.replace('fvp-menu-icon-svg', 'fvp-master-icon-svg'),
                hidden: true
            });
            ctx.iconRef.element.id = 'fvp-master-icon';
            ctx.iconRef.element.setAttribute('aria-label', 'Floating video menu');
            ctx.iconRef.element.title = 'Floating video menu';
            ctx.iconRef.element.style.zIndex = String(videoFloating.Z_INDEX.icon);
            // Seed the default position synchronously: a fixed element without left/top sits at its
            // static flow position, so showing the icon before the async storage load resolves made
            // it visibly jump once the saved position arrived.
            ctx.iconRef.setPosition?.(config.defaultIconPos?.left ?? 56, config.defaultIconPos?.top ?? 200);
            config.iconPosStorage.load().then((pos) => {
                // destroy() may have nulled iconRef while the load was in flight. Never override a
                // position the user already dragged to while the load was pending.
                if (!pos || !ctx.iconRef || ctx.state?.iconUserDragged) return;
                const left = parseFloat(pos.left);
                const top = parseFloat(pos.top);
                if (Number.isFinite(left) && Number.isFinite(top) && floating.clampFixedPosition) {
                    const clamped = floating.clampFixedPosition({ left, top, width: 46, height: 46, margin: 10 });
                    ctx.iconRef.setPosition?.(clamped.left, clamped.top);
                } else {
                    ctx.iconRef.setPosition?.(pos.left, pos.top);
                }
            }).catch(() => {});
            config.ensureLayoutReady();

            ctx.menuRef = floating.createPanelRoot({ className: 'fvp-menu', hidden: true });
            ctx.menuRef.element.id = 'fvp-menu';
            ctx.menuRef.element.setAttribute('role', 'menu');
            ctx.menuRef.element.setAttribute('aria-label', 'Detected videos');
            // The shared panel root sets a legacy inline z-index; the player scale owns this layer.
            ctx.menuRef.element.style.zIndex = String(videoFloating.Z_INDEX.menu);

            ctx.box = elHtml(
                'div',
                '',
                `
                <div id="fvp-wrapper"></div>
                <button id="fvp-center-play" type="button" aria-label="Resume video" hidden>⏸</button>
                <div id="fvp-left-drag"></div>
                <div id="fvp-left-panel">
                    <div id="fvp-video-order" class="fvp-side-badge" hidden>1/1</div>
                    <button id="fvp-vol-btn" class="fvp-btn" type="button" aria-label="Mute or unmute" title="Mute">🔊</button>
                    <button id="fvp-speed" class="fvp-btn" type="button" aria-label="Playback speed" aria-haspopup="true" aria-expanded="false" aria-controls="fvp-speed-popup" title="Speed" style="font-size:11px;font-weight:700">1.0x</button>
                    <div id="fvp-speed-popup" style="display:none; flex-direction:column; align-items:center; padding:10px 5px; gap:8px; border-radius:8px; background:rgba(0,0,0,0.85); bottom: 50%; transform: translateY(50%); max-height: calc(100% - 16px); overflow-y: auto;">
                        <span id="fvp-speed-value" style="font-size:11px; font-weight:bold; color:#fff; text-shadow:0 1px 2px rgba(0,0,0,0.8);">1.0x</span>
                        <input type="range" id="fvp-speed-slider" aria-label="Playback speed" min="0.1" max="4.0" step="0.1" value="1.0" style="writing-mode:vertical-lr; direction:rtl; width:18px; height:120px; margin:0; cursor:pointer;">
                    </div>
                    <button id="fvp-res" class="fvp-btn" type="button" aria-label="Video quality" aria-haspopup="true" aria-expanded="false" aria-controls="fvp-res-popup" title="Quality" style="font-size:11px;font-weight:700">HD</button>
                    <div id="fvp-res-popup" style="max-height: calc(100% - 16px); overflow-y: auto;"></div>
                    <button id="fvp-rotate" class="fvp-btn" type="button" aria-label="Rotate 90 degrees" title="Rotate">↻</button>
                    <button id="fvp-zoom" class="fvp-btn" type="button" aria-label="Zoom" title="Zoom">+</button>
                    <button id="fvp-fit" class="fvp-btn" type="button" aria-label="Fit: contain, cover or fill" title="Fit">⤢</button>
                    <button id="fvp-full" class="fvp-btn" type="button" aria-label="Fullscreen" title="Fullscreen">⛶</button>
                    <button id="fvp-close" class="fvp-btn" type="button" aria-label="Close floating player (Esc)" title="Close (Esc)">✕</button>
                </div>
                <div class="fvp-resize-handle fvp-resize-br"></div>
                <div class="fvp-resize-handle fvp-resize-bl"></div>
                <div id="fvp-ctrl" class="fvp-overlay">
                    <div id="fvp-seek-row">
                        <span id="fvp-time-display">0:00/0:00</span>
                        <div id="fvp-seek-container">
                            <div id="fvp-seek-track"><div id="fvp-buffer"></div></div>
                            <input type="range" id="fvp-seek" aria-label="Seek" min="0" max="10000" step="1" value="0">
                        </div>
                    </div>
                </div>
            `
            );
            ctx.box.id = 'fvp-container';
            ctx.box.setAttribute('role', 'region');
            ctx.box.setAttribute('aria-label', 'Floating video player');
            ctx.box.style.zIndex = String(videoFloating.Z_INDEX.player);
            ctx.box.style.display = 'none';
            document.body.appendChild(ctx.box);
        };

        const setupOutsideClickGuard = () => {
            const removeOutsideClick = floating.bindOutsideClickGuard({
                isOpen: () => ctx.menuRef.element.style.display !== 'none',
                containsTarget: (target) => ctx.iconRef.element.contains(target) || ctx.menuRef.element.contains(target),
                onOutside: () => ctx.menuRef.hide()
            });
            ctx.cleanup.push(removeOutsideClick);
        };

        return {
            ensureInitialized,
            resetIdle,
            setupOutsideClickGuard
        };
    };
})();
