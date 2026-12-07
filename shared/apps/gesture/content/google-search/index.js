(() => {
    const ext = globalThis.GestureExtension;
    const floating = ext.shared.floatingCore;

    const UI = {
        triggerSize: 36,
        panelOffset: 8,
        defaultPosition: { top: 130, left: 160 }
    };

    const FILTERS = [
        { name: 'Hour', unit: 'h', values: [1, 2, 3, 4, 6, 12] },
        { name: 'Day', unit: 'd', values: [1, 2, 3, 4, 5, 6, 7] },
        { name: 'Week', unit: 'w', values: [1, 2, 3, 4] },
        { name: 'Month', unit: 'm', values: [1, 2, 3, 6, 9, 12] },
        { name: 'Year', unit: 'y', values: [1, 2, 3, 4, 5] },
        { name: 'File', unit: 'file', values: ['PDF', 'DOC', 'XLS', 'PPT', 'TXT'] }
    ];

    const posStorage = floating.createPositionStorage('gesture_google_search_position_v1', UI.defaultPosition);

    const createFilterPanel = ({ onApplyTime, onApplyFile }) => {
        const panel = document.createElement('div');
        panel.className = 'grid';

        FILTERS.forEach((filter) => {
            const header = document.createElement('div');
            header.className = 'header';
            header.textContent = filter.name;
            panel.appendChild(header);

            filter.values.forEach((value) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'cell';
                button.textContent = filter.unit === 'file' ? value : `${value}${filter.unit.toUpperCase()}`;
                button.addEventListener('click', (event) => {
                    floating.stopFloatingEvent(event);
                    if (filter.unit === 'file') onApplyFile(value);
                    else onApplyTime(filter.unit, value);
                });
                panel.appendChild(button);
            });
        });

        return panel;
    };

    const isGoogleSearchPage = () => {
        const host = window.location.hostname.toLowerCase();
        const isGoogleHost = host === 'www.google.com' || host === 'google.com';
        return isGoogleHost && window.location.pathname === '/search' && /^https?:$/i.test(window.location.protocol);
    };

    // Replaces only the time (qdr:) entry of tbs, so other Google filters such as li:1 or image size survive.
    const buildTimeFilterUrl = (href, unit, amount) => {
        const url = new URL(href);
        const parts = (url.searchParams.get('tbs') || '').split(',').filter((part) => part && !part.startsWith('qdr:'));
        parts.push(`qdr:${unit}${amount > 1 ? amount : ''}`);
        url.searchParams.set('tbs', parts.join(','));
        return url.toString();
    };

    ext.googleSearch = { isGoogleSearchPage, buildTimeFilterUrl };

    ext.features.googleSearch = {
        shouldRun: ({ getConfig }) => {
            const config = getConfig();
            return isGoogleSearchPage() && config?.googleSearch?.enabled !== false;
        },
        init: ({ getConfig }) => {
            const configState = getConfig();
            if (configState?.googleSearch?.enabled === false) {
                return {
                    onConfigChange() {},
                    destroy() {}
                };
            }

            let config = { left: 0, top: 0, open: false };

            const triggerRef = floating.createTriggerElement({
                className: 'gesture-google-search-trigger',
                textContent: '🔍',
                hidden: true
            });

            const panelRef = floating.createPanelRoot({
                className: 'gesture-google-search-panel',
                hidden: true
            });

            const applyTimeFilter = (period, amount) => {
                window.location.assign(buildTimeFilterUrl(window.location.href, period, amount));
            };

            const applyFileFilter = (type) => {
                const input = document.querySelector('textarea[name="q"], input[name="q"]');
                const url = new URL(window.location.href);
                const currentQuery = (input?.value || url.searchParams.get('q') || '').replace(/\s*filetype:\w+/gi, '').trim();
                url.searchParams.set('q', [currentQuery, `filetype:${String(type).toLowerCase()}`].filter(Boolean).join(' '));
                window.location.assign(url.toString());
            };

            const filterGrid = createFilterPanel({ onApplyTime: applyTimeFilter, onApplyFile: applyFileFilter });
            panelRef.element.appendChild(filterGrid);

            const updateUI = () => {
                triggerRef.setPosition(config.left, config.top);
                triggerRef.element.classList.toggle('is-active', config.open);
                triggerRef.element.setAttribute('aria-expanded', String(config.open));

                if (config.open) {
                    panelRef.show('block');
                    const rect = triggerRef.element.getBoundingClientRect();
                    const pPos = floating.clampFixedPosition({
                        left: rect.left,
                        top: rect.bottom + UI.panelOffset,
                        width: panelRef.element.offsetWidth || 220,
                        height: panelRef.element.offsetHeight || 300
                    });
                    panelRef.setPosition(pPos.left, pPos.top);
                    panelRef.element.classList.add('is-visible');
                } else {
                    panelRef.hide();
                    panelRef.element.classList.remove('is-visible');
                }
            };

            const unbindDrag = floating.bindDragBehavior({
                target: triggerRef.element,
                getInitialPosition: () => ({ left: config.left, top: config.top }),
                onMove: ({ deltaX, deltaY, origin }) => {
                    const next = floating.clampFixedPosition({
                        left: origin.left + deltaX,
                        top: origin.top + deltaY,
                        width: UI.triggerSize,
                        height: UI.triggerSize,
                        margin: 8
                    });
                    config.left = next.left;
                    config.top = next.top;
                    triggerRef.element.classList.add('is-dragging');
                    updateUI();
                },
                onDragEnd: () => {
                    triggerRef.element.classList.remove('is-dragging');
                    posStorage.save(config.left, config.top);
                },
                onClick: () => {
                    config.open = !config.open;
                    updateUI();
                }
            });

            const unbindOutside = floating.bindOutsideClickGuard({
                isOpen: () => config.open,
                containsTarget: (t) => triggerRef.element.contains(t) || panelRef.element.contains(t),
                onOutside: () => {
                    config.open = false;
                    updateUI();
                }
            });

            // Escape closes the panel and returns focus to its trigger (outside click stays as is).
            const onKeydown = (event) => {
                if (event.key !== 'Escape' || !config.open) return;
                event.stopPropagation();
                config.open = false;
                updateUI();
                triggerRef.element.focus?.();
            };
            document.addEventListener('keydown', onKeydown);

            posStorage.load().then((pos) => {
                const initial = floating.clampFixedPosition({
                    left: pos.left,
                    top: pos.top,
                    width: UI.triggerSize,
                    height: UI.triggerSize,
                    margin: 8
                });
                config.left = initial.left;
                config.top = initial.top;
                triggerRef.show();
                updateUI();
            });

            return {
                onConfigChange() {},
                destroy() {
                    unbindDrag();
                    unbindOutside();
                    document.removeEventListener('keydown', onKeydown);
                    triggerRef.destroy();
                    panelRef.destroy();
                }
            };
        }
    };
})();
