(() => {
    const ext = globalThis.GestureExtension;

    const SELECTORS = [
        { container: '.block-body.js-replyNewMessageContainer', items: 'article.message--post, article.message' },
        { container: '.structItemContainer-group.js-threadList', items: '.structItem--thread, .structItem' },
        { container: '.structItemContainer', items: '.structItem--thread, .structItem' }
    ];

    // Dòng quảng cáo của XenForo SAM / voz nằm lẫn trong danh sách chủ đề (cùng class .structItem--thread). Không dựng
    // chúng vào cột: quảng cáo rộng cả hàng làm lệch bố cục, và bộ chặn quảng cáo có thể ẩn luôn khung bọc nào chứa chúng
    // (vd. `div[style]:has(.adsbypubpower)`), kéo theo cả danh sách chủ đề biến mất.
    const AD_ITEM_SELECTOR = '.samUnitWrapper, .samItem';
    const AD_CONTENT_SELECTOR = '.voz-adSlot, .adsbypubpower';
    const isAdItem = (item) => item.matches(AD_ITEM_SELECTOR) || !!item.querySelector(AD_CONTENT_SELECTOR);

    const lastViewportByWrapper = new WeakMap();

    const fitWrapperToViewport = (wrapper) => {
        if (!wrapper?.isConnected) return;

        const rect = wrapper.getBoundingClientRect();
        if (!rect.width) return;
        const viewportWidth = document.documentElement.clientWidth || window.innerWidth || 0;
        if (!viewportWidth) return;

        const currentRaw = wrapper.style.getPropertyValue('--fs-overflow-fix') || '';
        const prevViewportWidth = lastViewportByWrapper.get(wrapper) || 0;
        lastViewportByWrapper.set(wrapper, viewportWidth);

        // Reset only when the viewport widens so the same viewport width never oscillates under ResizeObserver.
        if (prevViewportWidth && viewportWidth > prevViewportWidth && currentRaw) {
            wrapper.style.removeProperty('--fs-overflow-fix');
            return;
        }

        const currentFix = parseFloat(currentRaw) || 0;
        const overflowLeft = Math.max(0, -rect.left);
        const overflowRight = Math.max(0, rect.right - viewportWidth);
        const residualOverflow = overflowLeft + overflowRight;
        if (residualOverflow <= 1) return;

        const nextOverflow = Math.min(Math.ceil(currentFix + residualOverflow + 0.5), Math.floor(viewportWidth / 2));
        const nextFix = nextOverflow > 1 ? `${nextOverflow}px` : '';
        if (currentRaw === nextFix) return;
        wrapper.style.setProperty('--fs-overflow-fix', nextFix);
    };

    const getDirectItems = (container, itemSelector) => {
        const scopedSelector = itemSelector
            .split(',')
            .map((selector) => selector.trim())
            .filter(Boolean)
            .map((selector) => `:scope > ${selector}`)
            .join(', ');

        return scopedSelector ? Array.from(container.querySelectorAll(scopedSelector)).filter((item) => !isAdItem(item)) : [];
    };

    // moveBefore giữ nguyên trạng thái iframe (YouTube, tweet) khi dời bài; appendChild sẽ tải lại iframe đó.
    const moveNode = (parent, node) => {
        if (typeof parent.moveBefore === 'function' && parent.isConnected && node.isConnected) {
            try {
                parent.moveBefore(node, null);
                return;
            } catch {
                // Không dời được bằng moveBefore thì rơi xuống appendChild bên dưới.
            }
        }
        parent.appendChild(node);
    };

    // Tính toán thuần số học: phân bổ tham lam theo cột thấp hơn, trả về chỉ số cột (0 = trái, 1 = phải).
    const assignColumns = (heights) => {
        const columnTotals = [0, 0];
        return heights.map((height) => {
            const target = columnTotals[0] <= columnTotals[1] ? 0 : 1;
            columnTotals[target] += Math.max(height, 1);
            return target;
        });
    };

    // Khoảng cách giữa các cột là biến CSS --fs-gap trên <html> (controller đặt), không phải style của khung bọc:
    // khung có thuộc tính style bị các bộ lọc kiểu `div[style]:has(...)` khớp nhầm.
    const createMasonry = (container, itemSelector) => {
        const items = getDirectItems(container, itemSelector);
        if (items.length < 2) return null;

        // Snapshot thứ tự con gốc của container để rollback khi lỗi giữa chừng làm bài bị kẹt trong cột.
        const originalChildren = Array.from(container.childNodes || container.children || []);

        const wrapper = document.createElement('div');
        wrapper.className = 'fs-wrapper';

        const left = document.createElement('div');
        const right = document.createElement('div');
        left.className = 'fs-column';
        right.className = 'fs-column';
        const columns = [left, right];
        wrapper.append(left, right);

        let resizeObserver = null;
        const scheduleFit = () => requestAnimationFrame(() => fitWrapperToViewport(wrapper));

        try {
            const supportsMoveBefore =
                typeof left.moveBefore === 'function' && typeof right.moveBefore === 'function';
            if (supportsMoveBefore) {
                container.parentNode?.insertBefore(wrapper, container);
                // Vòng ghi 1: trải đều items vào 2 cột để chúng đạt đúng chiều rộng cột cuối cùng.
                items.forEach((item, index) => moveNode(columns[index % 2], item));
                // Vòng đọc: đo chiều cao hàng loạt — chỉ flush layout một lần thay vì mỗi item.
                const targets = assignColumns(items.map((item) => item.offsetHeight));
                // Vòng ghi 2: moveBefore giữ nguyên iframe/embed khi xếp lại đúng cột.
                items.forEach((item, index) => moveNode(columns[targets[index]], item));
            } else {
                // Không có moveBefore: đo trước rồi chỉ appendChild một lần để tránh tải lại iframe 2 lần.
                const targets = assignColumns(items.map((item) => item.offsetHeight));
                container.parentNode?.insertBefore(wrapper, container);
                items.forEach((item, index) => columns[targets[index]].appendChild(item));
            }

            scheduleFit();

            if (typeof ResizeObserver !== 'undefined') {
                resizeObserver = new ResizeObserver(() => scheduleFit());
                resizeObserver.observe(wrapper);
                resizeObserver.observe(left);
                resizeObserver.observe(right);
            }

            container.classList.add('fs-original-hidden');
        } catch (error) {
            console.warn('[GestureExtension] forum layout failed, restoring original items', error);
            resizeObserver?.disconnect();
            try {
                originalChildren.forEach((node) => container.appendChild(node));
            } catch (restoreError) {
                console.warn('[GestureExtension] forum layout rollback failed', restoreError);
            }
            wrapper.remove();
            container.classList.remove('fs-original-hidden');
            return null;
        }

        // Bài page đã gỡ khỏi DOM (parentElement null) thì quên đi: không để items tích tụ
        // theo thời gian sống của trang, và không hồi sinh chúng khi dọn layout.
        const pruneDeadItems = () => {
            for (let index = items.length - 1; index >= 0; index -= 1) {
                if (!items[index].parentElement) items.splice(index, 1);
            }
        };

        return {
            wrapper,
            container,
            columns,
            items,
            originalChildren,
            resizeObserver,

            // Bài mới XenForo chèn vào container đang ẩn: nối cuối cột ngắn hơn, chỉ đo chiều cao cột một lần.
            absorbNewItems() {
                if (!wrapper.isConnected || !container.isConnected) return 0;
                pruneDeadItems();
                const fresh = getDirectItems(container, itemSelector).filter(
                    (item) => item.parentElement?.isConnected !== false && item.isConnected !== false
                );
                if (!fresh.length) return 0;

                const heights = columns.map((column) => column.offsetHeight);
                fresh.forEach((item) => {
                    const target = heights[0] <= heights[1] ? 0 : 1;
                    moveNode(columns[target], item);
                    heights[target] += item.offsetHeight;
                    items.push(item);
                });
                return fresh.length;
            },

            // Đo lại chiều cao; nếu có bài sai cột thì đặt lại mọi bài còn trong cột theo thứ tự gốc.
            rebalance() {
                pruneDeadItems();
                const live = items.filter((item) => columns.includes(item.parentElement));
                const targets = assignColumns(live.map((item) => item.offsetHeight));
                const misplaced = live.some((item, index) => item.parentElement !== columns[targets[index]]);
                if (!misplaced) return;
                live.forEach((item, index) => moveNode(columns[targets[index]], item));
            }
        };
    };

    const destroyMasonry = (instance) => {
        if (!instance) return;
        instance.resizeObserver?.disconnect();
        // Chỉ trả bài còn nằm trong cột; bài page đã xóa khỏi cột thì không được hồi sinh.
        const returning = instance.items.filter((item) => instance.columns.includes(item.parentElement));
        const returningSet = new Set(returning);
        const original = instance.originalChildren || [];
        const originalSet = new Set(original);
        // Trả bài theo đúng thứ tự con gốc của container: append tuần tự từng bài như cũ sẽ
        // đẩy mọi node không phải bài (dòng quảng cáo xen giữa danh sách chủ đề, nút phân trang…)
        // lên đầu container và xáo trộn trang khi người dùng tắt layout.
        const ordered = [];
        original.forEach((node) => {
            if (node.parentElement === instance.container || returningSet.has(node)) ordered.push(node);
        });
        returning.forEach((item) => {
            if (!originalSet.has(item)) ordered.push(item);
        });
        Array.from(instance.container.childNodes || instance.container.children || []).forEach((node) => {
            if (!originalSet.has(node) && !returningSet.has(node)) ordered.push(node);
        });
        ordered.forEach((node) => moveNode(instance.container, node));
        instance.container.classList.remove('fs-original-hidden');
        instance.wrapper.remove();
    };

    ext.features.forumLayout = {
        selectors: SELECTORS,
        createMasonry,
        destroyMasonry
    };
})();
