(() => {
    const ext = globalThis.GestureExtension;
    ext.gestures = ext.gestures || {};

    const clampScrollTop = (value, element) => Math.max(0, Math.min(value, element.scrollHeight - element.clientHeight));

    const getEdgeStrength = (x, widthConfig, sideConfig) => {
        // Width không hợp lệ (NaN/Infinity) thì dùng mặc định 40; kẹp tối đa một nửa viewport
        // để vùng mép không nuốt gần hết thao tác chạm.
        const numericWidth = Number(widthConfig);
        const fallbackWidth = Number.isFinite(numericWidth) ? numericWidth : 40;
        const viewportWidth = Number(innerWidth);
        const maxWidth = Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.max(1, viewportWidth / 2) : Infinity;
        const width = Math.min(Math.max(fallbackWidth, 1), maxWidth);

        const clampUnit = (value) => Math.max(0, Math.min(1, value));
        if (!Number.isFinite(Number(x))) return 0;

        if (sideConfig === 'left') {
            return clampUnit(1 - x / width);
        }
        if (sideConfig === 'right') {
            return clampUnit(1 - (innerWidth - x) / width);
        }

        if (x <= width) {
            return clampUnit(1 - x / width);
        }
        if (x >= innerWidth - width) {
            return clampUnit(1 - (innerWidth - x) / width);
        }
        return 0;
    };

    const SCROLLABLE_OVERFLOW = ['auto', 'scroll', 'overlay'];
    const canScrollY = (element) => element.scrollHeight > element.clientHeight + 1;

    // Đi từ node chạm ra ngoài theo composed path, lấy phần tử cuộn dọc được đầu tiên.
    // Không có thì dùng trang, nhưng chỉ khi trang thật sự cuộn được — trừ khi chạm đi qua
    // tổ tiên modal/không cuộn được (overflow hidden/clip hoặc <dialog>): khi đó không cuộn
    // trang sau lớp phủ mà trả về null.
    const findScrollTarget = (path) => {
        for (const node of path) {
            if (node?.nodeType !== 1) continue;
            const overflowY = getComputedStyle(node).overflowY;
            if (SCROLLABLE_OVERFLOW.includes(overflowY) && canScrollY(node)) return node;
            if (overflowY === 'hidden' || overflowY === 'clip' || node.tagName === 'DIALOG') return null;
        }
        const root = document.scrollingElement || document.documentElement;
        return canScrollY(root) ? root : null;
    };

    const isReducedMotion = () =>
        typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

    const createScrollManager = (state) => {
        const getEdgeElement = () => state.edge.element || document.scrollingElement || document.documentElement;

        // Cache maxScrollTop theo phần tử: chỉ đọc scrollHeight/clientHeight khi phần tử đổi,
        // khi bắt đầu momentum mới, hoặc khi viewport resize — không đọc mỗi RAF. Khi trang mới
        // tải còn đang giãn, giới hạn tần suất đọc lại nếu đích vẫn vượt đáy đã cache.
        const MAX_REFRESH_COOLDOWN_MS = 120;
        let cachedMaxElement = null;
        let cachedMaxScrollTop = 0;
        let cachedMaxRefreshedAt = 0;
        const refreshMaxScrollTop = (element) => {
            cachedMaxElement = element;
            cachedMaxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
            cachedMaxRefreshedAt = Date.now();
            return cachedMaxScrollTop;
        };
        const getMaxScrollTop = (element) => (element === cachedMaxElement ? cachedMaxScrollTop : refreshMaxScrollTop(element));
        const maybeRefreshMaxScrollTop = (value, element) => {
            const currentMax = getMaxScrollTop(element);
            if (value > currentMax && Date.now() - cachedMaxRefreshedAt >= MAX_REFRESH_COOLDOWN_MS) {
                return refreshMaxScrollTop(element);
            }
            return currentMax;
        };
        const clampCachedScrollTop = (value, element) => Math.max(0, Math.min(value, getMaxScrollTop(element)));
        // Kẹp đích cuộn bằng max đã cache cho đường nóng touchmove: chỉ đọc lại
        // scrollHeight/clientHeight khi đích vượt đáy đã cache (có cooldown tránh layout thrash lúc tải trang).
        const clampTargetScrollTop = (value, element) => {
            maybeRefreshMaxScrollTop(value, element);
            return clampCachedScrollTop(value, element);
        };
        const invalidateMaxScrollTop = () => {
            cachedMaxElement = null;
            cachedMaxScrollTop = 0;
            cachedMaxRefreshedAt = 0;
        };
        if (typeof addEventListener === 'function') {
            addEventListener('resize', invalidateMaxScrollTop, { passive: true });
        }

        const requestEdgeRender = () => {
            if (state.edge.renderRAF) return;
            const reducedMotion = isReducedMotion();
            // Không refresh max ở đầu chuỗi render: getMaxScrollTop đã cache theo phần tử
            // và chỉ đọc lại khi đích vượt max (xử lý trong step/clampTargetScrollTop).

            const step = (time) => {
                const element = getEdgeElement();
                // Trang vô hạn append nội dung giữa cử chỉ: đích vượt max đã cache thì đọc lại
                // scrollHeight (có cooldown) thay vì kẹt ở đáy cũ tới lần nhấc ngón sau.
                maybeRefreshMaxScrollTop(state.edge.targetScrollTop, element);
                const target = clampCachedScrollTop(state.edge.targetScrollTop, element);
                if (reducedMotion) {
                    element.scrollTop = target;
                    state.edge.renderRAF = null;
                    state.edge.renderTime = 0;
                    return;
                }
                const current = element.scrollTop;
                const delta = target - current;

                if (Math.abs(delta) < 0.5) {
                    if (current !== target) {
                        element.scrollTop = target;
                    }
                    state.edge.renderRAF = null;
                    state.edge.renderTime = 0;
                    return;
                }

                const deltaTime = state.edge.renderTime ? Math.min(Math.max(time - state.edge.renderTime, 1), 50) : 16;
                state.edge.renderTime = time;
                // Lerp độc lập tốc độ khung hình: mỗi cửa sổ 16ms giữ lại 5% quãng còn thiếu
                // khi ngón đang chạm (60% sau khi nhấc tay). Không cap bước: cap cũ theo
                // deltaTime khiến vuốt nhanh bị tụt lại phía sau ngón rồi đuổi dài sau khi nhấc.
                const retention = Math.pow(state.edge.active ? 0.05 : 0.6, deltaTime / 16);
                const next = current + delta * (1 - retention);
                element.scrollTop = next;
                state.edge.renderRAF = requestAnimationFrame(step);
            };

            state.edge.renderRAF = requestAnimationFrame(step);
        };

        const stopEdgeRender = () => {
            cancelAnimationFrame(state.edge.renderRAF);
            state.edge.renderRAF = null;
            state.edge.renderTime = 0;
        };

        const stopMomentum = () => {
            cancelAnimationFrame(state.momentumRAF);
            state.momentumRAF = null;
            state.momentumTime = 0;
        };

        const startMomentum = (velocity) => {
            stopMomentum();
            const element = getEdgeElement();
            if (isReducedMotion()) {
                // Không quán tính khi giảm chuyển động: nhảy thẳng tới đích mép rồi dừng.
                stopEdgeRender();
                refreshMaxScrollTop(element);
                element.scrollTop = clampCachedScrollTop(state.edge.targetScrollTop, element);
                return;
            }
            stopEdgeRender();
            refreshMaxScrollTop(element);
            // Momentum đi từ vị trí hiện tại: chạm đích render còn dang dở trước để quãng
            // target-current không bị mất và điểm dừng không lệch khỏi chỗ ngón đã vuốt tới.
            element.scrollTop = clampCachedScrollTop(state.edge.targetScrollTop, element);
            const decayPerFrame = 0.94;
            const minVelocity = 8;

            const step = (time) => {
                const deltaTime = state.momentumTime ? Math.min(Math.max(time - state.momentumTime, 8), 34) : 16;
                state.momentumTime = time;
                const decay = Math.pow(decayPerFrame, deltaTime / 16);
                velocity *= decay;
                if (Math.abs(velocity) < minVelocity) {
                    state.momentumRAF = null;
                    state.momentumTime = 0;
                    return;
                }
                const previous = element.scrollTop;
                const nextTop = previous + (velocity * deltaTime) / 1000;
                if (nextTop > getMaxScrollTop(element)) refreshMaxScrollTop(element);
                element.scrollTop = clampCachedScrollTop(nextTop, element);
                if (element.scrollTop === previous) {
                    state.momentumRAF = null;
                    state.momentumTime = 0;
                    return;
                }
                state.momentumRAF = requestAnimationFrame(step);
            };

            state.momentumRAF = requestAnimationFrame(step);
        };

        const destroy = () => {
            stopEdgeRender();
            stopMomentum();
            invalidateMaxScrollTop();
            if (typeof removeEventListener === 'function') {
                removeEventListener('resize', invalidateMaxScrollTop);
            }
        };

        return {
            requestEdgeRender,
            stopEdgeRender,
            startMomentum,
            stopMomentum,
            clampTargetScrollTop,
            destroy
        };
    };

    ext.gestures.mobileScroll = {
        clampScrollTop,
        getEdgeStrength,
        findScrollTarget,
        createScrollManager
    };
})();
