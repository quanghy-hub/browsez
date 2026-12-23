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

            const unitLabel = { h: 'giờ', d: 'ngày', w: 'tuần', m: 'tháng', y: 'năm' }[filter.unit];
            filter.values.forEach((value) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'cell';
                button.textContent = filter.unit === 'file' ? value : `${value}${filter.unit.toUpperCase()}`;
                // Nhãn chữ trên nút ('1H') không tự giải thích ngoài ngữ cảnh cột; đặt aria-label đầy đủ.
                button.setAttribute('aria-label', filter.unit === 'file' ? `Lọc file ${value}` : `${value} ${unitLabel} qua`);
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

    const GOOGLE_HOST_RE = /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/;

    const isGoogleSearchPage = () => {
        const host = window.location.hostname.toLowerCase();
        const isGoogleHost = GOOGLE_HOST_RE.test(host);
        const { pathname } = window.location;
        return isGoogleHost && (pathname === '/search' || pathname === '/search/') && /^https?:$/i.test(window.location.protocol);
    };

    // Decode một component của query (xử lý cả '+'), lỗi decode thì giữ nguyên chuỗi gốc.
    const decodeQueryComponent = (value) => {
        try {
            return decodeURIComponent(String(value).replace(/\+/g, ' '));
        } catch {
            return String(value);
        }
    };

    // Encode nhưng giữ ',' và ':' nguyên văn: searchParams.set sẽ mã hoá chúng thành %2C/%3A làm URL khó đọc.
    const encodeQueryComponent = (value) => encodeURIComponent(String(value)).replace(/%2C/gi, ',').replace(/%3A/gi, ':');

    // Replaces only the time (qdr:) entry of tbs, so other Google filters such as li:1 or image size survive.
    // Parse mọi tham số tbs (kể cả khi lặp lại) thành các cặp key:value, bỏ đúng cặp qdr đang đặt và ghép lại
    // thành một tbs duy nhất nối bằng ','; các tham số khác giữ nguyên văn bản gốc, không bị re-encode.
    const buildTimeFilterUrl = (href, unit, amount) => {
        const rawHref = String(href);
        const hashIndex = rawHref.indexOf('#');
        const hash = hashIndex >= 0 ? rawHref.slice(hashIndex) : '';
        const withoutHash = hashIndex >= 0 ? rawHref.slice(0, hashIndex) : rawHref;
        const queryIndex = withoutHash.indexOf('?');
        const base = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
        const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '';
        const segments = rawQuery ? rawQuery.split('&') : [];

        const pairs = [];
        const keptSegments = [];
        let tbsInserted = false;

        const pushTbsSegment = () => {
            if (tbsInserted) return;
            tbsInserted = true;
            const encoded = pairs
                .map((pair) =>
                    pair.value === null
                        ? encodeQueryComponent(pair.key)
                        : `${encodeQueryComponent(pair.key)}:${encodeQueryComponent(pair.value)}`
                )
                .join(',');
            keptSegments.push(`tbs=${encoded}`);
        };

        segments.forEach((segment) => {
            const eqIndex = segment.indexOf('=');
            const rawKey = eqIndex >= 0 ? segment.slice(0, eqIndex) : segment;
            const decodedKey = decodeQueryComponent(rawKey).toLowerCase();
            // Đổi khung thời gian phải quay về trang 1 để không bị kẹt ở offset start= cũ.
            if (decodedKey === 'start') return;
            if (decodedKey !== 'tbs') {
                keptSegments.push(segment);
                return;
            }
            const rawValue = eqIndex >= 0 ? segment.slice(eqIndex + 1) : '';
            // Decode trước khi tách cặp để cả tbs viết thường lẫn dạng mã hoá (%2C/%3A) đều nhận diện đúng qdr cũ.
            decodeQueryComponent(rawValue)
                .split(',')
                .filter(Boolean)
                .forEach((pairText) => {
                    const colonIndex = pairText.indexOf(':');
                    const key = colonIndex >= 0 ? pairText.slice(0, colonIndex) : pairText;
                    // Hàm này chỉ đặt qdr:; qdf và mọi filter khác được giữ nguyên.
                    if (key.toLowerCase() === 'qdr') return;
                    pairs.push({ key, value: colonIndex >= 0 ? pairText.slice(colonIndex + 1) : null });
                });
            pushTbsSegment();
        });

        pairs.push({ key: 'qdr', value: `${unit}${amount > 1 ? amount : ''}` });
        if (!tbsInserted) pushTbsSegment();
        // pushTbsSegment chạy ở vị trí tbs đầu tiên, nhưng pairs vừa thêm qdr sau cùng; dựng lại segment tbs đó.
        const tbsIndex = keptSegments.findIndex((segment) => segment.startsWith('tbs='));
        if (tbsIndex >= 0) {
            const encoded = pairs
                .map((pair) =>
                    pair.value === null
                        ? encodeQueryComponent(pair.key)
                        : `${encodeQueryComponent(pair.key)}:${encodeQueryComponent(pair.value)}`
                )
                .join(',');
            keptSegments[tbsIndex] = `tbs=${encoded}`;
        }

        return `${base}?${keptSegments.join('&')}${hash}`;
    };

    ext.googleSearch = { isGoogleSearchPage, buildTimeFilterUrl };

    ext.features.googleSearch = {
        shouldRun: ({ getConfig }) => {
            const config = getConfig();
            return isGoogleSearchPage() && config?.googleSearch?.enabled !== false;
        },
        init: ({ getConfig }) => {
            let destroyed = false;
            let activeInstance = null;

            const isEnabled = (cfg) => (cfg ?? getConfig?.())?.googleSearch?.enabled !== false;

            const createInstance = () => {
                let instanceDestroyed = false;
                let loaded = false;
                let config = { left: UI.defaultPosition.left, top: UI.defaultPosition.top, open: false };

                const finiteCoord = (value, fallback) => {
                    if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
                    if (typeof value === 'string' && value.trim() !== '') {
                        const parsed = Number(value);
                        return Number.isFinite(parsed) ? parsed : fallback;
                    }
                    return fallback;
                };

                const clampTriggerPosition = (pos) =>
                    floating.clampFixedPosition({
                        left: finiteCoord(pos?.left, UI.defaultPosition.left),
                        top: finiteCoord(pos?.top, UI.defaultPosition.top),
                        width: UI.triggerSize,
                        height: UI.triggerSize,
                        margin: 8
                    });

                const triggerRef = floating.createTriggerElement({
                    className: 'gesture-google-search-trigger',
                    textContent: '🔍',
                    hidden: true
                });
                // createTriggerElement không nhận aria-label/title: nút chỉ có biểu tượng 🔍 nên phải
                // tự đặt nhãn (updateUI bổ sung aria-expanded khi mở/đóng panel).
                triggerRef.element.title = 'Lọc kết quả tìm kiếm';
                triggerRef.element.setAttribute('aria-label', 'Lọc kết quả tìm kiếm Google');
                triggerRef.element.setAttribute('aria-haspopup', 'true');

                const panelRef = floating.createPanelRoot({
                    className: 'gesture-google-search-panel',
                    hidden: true
                });

                const applyTimeFilter = (period, amount) => {
                    window.location.assign(buildTimeFilterUrl(window.location.href, period, amount));
                };

                const stripFiletypeOperators = (query) =>
                    String(query || '')
                        .replace(/"[^"]*"|((?:^|\s)-?(?:filetype|ext):\S+)/gi, (match, operator) => (operator ? ' ' : match))
                        .replace(/\s+/g, ' ')
                        .trim();

                const applyFileFilter = (type) => {
                    const input = document.querySelector('textarea[name="q"], input[name="q"]');
                    const url = new URL(window.location.href);
                    const currentQuery = stripFiletypeOperators(input?.value || url.searchParams.get('q') || '');
                    url.searchParams.delete('start');
                    url.searchParams.set('q', [currentQuery, `filetype:${String(type).toLowerCase()}`].filter(Boolean).join(' '));
                    window.location.assign(url.toString());
                };

                const filterGrid = createFilterPanel({ onApplyTime: applyTimeFilter, onApplyFile: applyFileFilter });
                panelRef.element.appendChild(filterGrid);

                const updateUI = () => {
                    if (instanceDestroyed) return;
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

                let dragFrameId = 0;
                const scheduleDragUpdate = () => {
                    if (dragFrameId) return;
                    if (typeof requestAnimationFrame === 'function') {
                        dragFrameId = requestAnimationFrame(() => {
                            dragFrameId = 0;
                            updateUI();
                        });
                    } else {
                        updateUI();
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
                        scheduleDragUpdate();
                    },
                    onDragEnd: () => {
                        if (dragFrameId && typeof cancelAnimationFrame === 'function') {
                            cancelAnimationFrame(dragFrameId);
                            dragFrameId = 0;
                        }
                        updateUI();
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
                    event.preventDefault?.();
                    event.stopPropagation();
                    config.open = false;
                    updateUI();
                    triggerRef.element.focus?.();
                };
                document.addEventListener('keydown', onKeydown);

                const onResize = () => {
                    if (instanceDestroyed || !loaded) return;
                    const next = clampTriggerPosition(config);
                    config.left = next.left;
                    config.top = next.top;
                    updateUI();
                };
                window.addEventListener('resize', onResize, { passive: true });

                posStorage.load().then((pos) => {
                    if (instanceDestroyed) return;
                    loaded = true;
                    const initial = clampTriggerPosition(pos);
                    config.left = initial.left;
                    config.top = initial.top;
                    triggerRef.show();
                    updateUI();
                });

                return {
                    destroy() {
                        if (instanceDestroyed) return;
                        instanceDestroyed = true;
                        if (dragFrameId && typeof cancelAnimationFrame === 'function') {
                            cancelAnimationFrame(dragFrameId);
                            dragFrameId = 0;
                        }
                        unbindDrag();
                        unbindOutside();
                        document.removeEventListener('keydown', onKeydown);
                        window.removeEventListener('resize', onResize);
                        triggerRef.destroy();
                        panelRef.destroy();
                    }
                };
            };

            const startInstance = () => {
                if (destroyed || activeInstance || !isEnabled()) return;
                activeInstance = createInstance();
            };

            const stopInstance = () => {
                activeInstance?.destroy();
                activeInstance = null;
            };

            startInstance();

            return {
                onConfigChange(nextConfig) {
                    if (destroyed) return;
                    if (isEnabled(nextConfig)) {
                        startInstance();
                    } else {
                        stopInstance();
                    }
                },
                destroy() {
                    destroyed = true;
                    stopInstance();
                }
            };
        }
    };
})();
