(() => {
    const ext = globalThis.GestureExtension;
    const { DEFAULT_POPUP_PANEL_ORDER } = ext.shared.config;

    const getPanelOrder = (popupRoot) =>
        Array.from(popupRoot.querySelectorAll('.card[data-panel-id]'))
            .map((card) => card.dataset.panelId)
            .filter((value) => typeof value === 'string' && value);

    const getOrderedPanelCards = (order, panelCards) => {
        const requestedOrder = Array.isArray(order) && order.length ? order : DEFAULT_POPUP_PANEL_ORDER;
        const usedPanelIds = new Set();
        const orderedCards = requestedOrder
            .map((panelId) => panelCards.find((entry) => entry.dataset.panelId === panelId))
            .filter((card) => {
                const panelId = card?.dataset?.panelId;
                if (!panelId || usedPanelIds.has(panelId)) {
                    return false;
                }
                usedPanelIds.add(panelId);
                return true;
            });
        const missingCards = panelCards.filter((card) => !usedPanelIds.has(card.dataset.panelId));
        return [...orderedCards, ...missingCards];
    };

    const applyPanelOrder = (order, popupRoot, panelCards) => {
        const orderedCards = getOrderedPanelCards(order, panelCards);
        const currentCards = Array.from(popupRoot.querySelectorAll('.card[data-panel-id]'));
        const isAlreadyApplied =
            orderedCards.length === currentCards.length && orderedCards.every((card, index) => card === currentCards[index]);
        if (isAlreadyApplied) {
            return;
        }
        orderedCards.forEach((card) => popupRoot.appendChild(card));
    };

    const ordersEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((id, i) => id === b[i]);

    const savePanelOrder = (config, popupRoot, panelCards, scheduleAutoSave, previousOrder) => {
        if (!config) return;
        const nextOrder = getPanelOrder(popupRoot);
        const baselineOrder = Array.isArray(previousOrder) ? previousOrder : config.runtime?.popupPanelOrder;
        if (ordersEqual(nextOrder, baselineOrder)) return;
        config.runtime = config.runtime || {};
        config.runtime.popupPanelOrder = nextOrder;
        scheduleAutoSave();
    };

    /**
     * Wire drag-and-drop reorder for panel cards.
     * @param {object} deps
     * @param {HTMLElement} deps.popupRoot
     * @param {HTMLElement[]} deps.panelCards
     * @param {HTMLElement[]} deps.dragHandles
     * @param {() => object|null} deps.getConfig
     * @param {() => void} deps.scheduleAutoSave
     * @returns {{ applyPanelOrder: (order: string[]) => void }}
     */
    const initPanelReorder = ({ popupRoot, panelCards, dragHandles, getConfig, scheduleAutoSave }) => {
        let draggingCard = null;
        let dragStartOrder = null;

        const moveCard = (card, target, pointerY) => {
            if (!target || target === card) return;
            const bounds = target.getBoundingClientRect();
            const before = pointerY < bounds.top + bounds.height / 2;
            popupRoot.insertBefore(card, before ? target : target.nextSibling);
        };

        // Touch/pen has no HTML5 dragstart, so the same reorder runs on pointer events.
        const startPointerDrag = (event, card) => {
            if (event.pointerType === 'mouse') return;
            event.preventDefault();
            draggingCard = card;
            dragStartOrder = getPanelOrder(popupRoot);
            card.classList.add('is-dragging');
            const pointerId = event.pointerId;
            const captureTarget = event.currentTarget;
            if (typeof captureTarget?.setPointerCapture === 'function' && pointerId !== undefined) {
                try {
                    captureTarget.setPointerCapture(pointerId);
                } catch {
                    // Ignore synthetic or already-released pointers.
                }
            }
            const onMove = (moveEvent) => {
                if (moveEvent.pointerId !== pointerId) return;
                moveEvent.preventDefault();
                const target = document.elementFromPoint?.(moveEvent.clientX, moveEvent.clientY)?.closest?.('.card[data-panel-id]');
                moveCard(card, target, moveEvent.clientY);
            };
            const onEnd = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onEnd);
                window.removeEventListener('pointercancel', onEnd);
                card.classList.remove('is-dragging');
                draggingCard = null;
                const previousOrder = dragStartOrder;
                dragStartOrder = null;
                savePanelOrder(getConfig(), popupRoot, panelCards, scheduleAutoSave, previousOrder);
            };
            window.addEventListener('pointermove', onMove, { passive: false });
            window.addEventListener('pointerup', onEnd);
            window.addEventListener('pointercancel', onEnd);
        };

        panelCards.forEach((card) => {
            card.draggable = false;

            card.addEventListener('dragstart', (event) => {
                draggingCard = card;
                dragStartOrder = getPanelOrder(popupRoot);
                card.classList.add('is-dragging');
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', card.dataset.panelId || '');
            });

            card.addEventListener('dragover', (event) => {
                if (!draggingCard || draggingCard === card) return;
                event.preventDefault();
                moveCard(draggingCard, card, event.clientY);
            });

            card.addEventListener('dragend', () => {
                card.classList.remove('is-dragging');
                draggingCard = null;
                card.draggable = false;
                const previousOrder = dragStartOrder;
                dragStartOrder = null;
                savePanelOrder(getConfig(), popupRoot, panelCards, scheduleAutoSave, previousOrder);
            });
        });

        dragHandles.forEach((handle) => {
            const card = handle.closest('.card[data-panel-id]');
            if (!card) return;

            handle.addEventListener('pointerdown', (event) => {
                card.draggable = true;
                startPointerDrag(event, card);
            });

            // Keyboard reorder: the handle is a real button, so Enter/Space already work and
            // the arrows move the card one slot without a drag session.
            handle.addEventListener('keydown', (event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                const direction = event.key === 'ArrowUp' ? 'previousElementSibling' : 'nextElementSibling';
                let sibling = card[direction];
                while (sibling && !sibling.matches?.('.card[data-panel-id]')) {
                    sibling = sibling[direction];
                }
                if (!sibling) return;
                if (event.key === 'ArrowUp') popupRoot.insertBefore(card, sibling);
                else popupRoot.insertBefore(sibling, card);
                savePanelOrder(getConfig(), popupRoot, panelCards, scheduleAutoSave);
                handle.focus();
            });

            const resetDraggable = () => {
                if (!draggingCard) {
                    card.draggable = false;
                }
            };

            handle.addEventListener('pointerup', resetDraggable);
            handle.addEventListener('pointercancel', resetDraggable);
        });

        return {
            applyPanelOrder: (order) => applyPanelOrder(order, popupRoot, panelCards)
        };
    };

    ext.ui = ext.ui || {};
    ext.ui.popupPanelReorder = { initPanelReorder };
})();
