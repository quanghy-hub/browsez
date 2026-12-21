(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});
    const viewport = ext.shared.viewportCore;
    const EDITABLE_SELECTION_PANEL_MARGIN = 8;

    let editableSelectionPanel = null;
    let editableSelectionPanelMeta = null;
    let editableSelectionPanelText = null;
    // What a click / Enter does in the current mode (offer: translate, result: apply, error: retry).
    let editableSelectionActionHandler = null;

    const applyEditableSelectionPanelPosition = (anchor) => {
        if (!editableSelectionPanel || !anchor) {
            return;
        }
        const width = editableSelectionPanel.offsetWidth;
        const height = editableSelectionPanel.offsetHeight;
        const centeredLeft = anchor.x - width / 2;
        const vv = window.visualViewport;
        let next;
        if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.height)) {
            const offsetLeft = Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
            const offsetTop = Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
            const minLeft = offsetLeft + EDITABLE_SELECTION_PANEL_MARGIN;
            const maxLeft = Math.max(minLeft, offsetLeft + vv.width - width - EDITABLE_SELECTION_PANEL_MARGIN);
            const minTop = offsetTop + EDITABLE_SELECTION_PANEL_MARGIN;
            const maxTop = Math.max(minTop, offsetTop + vv.height - height - EDITABLE_SELECTION_PANEL_MARGIN);
            next = {
                left: Math.max(minLeft, Math.min(centeredLeft, maxLeft)),
                top: Math.max(minTop, Math.min(anchor.y, maxTop))
            };
        } else {
            next = viewport?.fitPanelToViewport?.({
                preferredLeft: centeredLeft,
                preferredTop: anchor.y,
                panelWidth: width,
                panelHeight: height,
                margin: EDITABLE_SELECTION_PANEL_MARGIN
            }) || {
                left: Math.max(
                    EDITABLE_SELECTION_PANEL_MARGIN,
                    Math.min(centeredLeft, window.innerWidth - width - EDITABLE_SELECTION_PANEL_MARGIN)
                ),
                top: Math.max(
                    EDITABLE_SELECTION_PANEL_MARGIN,
                    Math.min(anchor.y, window.innerHeight - height - EDITABLE_SELECTION_PANEL_MARGIN)
                )
            };
        }

        editableSelectionPanel.style.left = `${next.left}px`;
        editableSelectionPanel.style.top = `${next.top}px`;
    };

    const runAction = (event) => {
        if (typeof editableSelectionActionHandler !== 'function') return;
        event.preventDefault();
        event.stopPropagation();
        editableSelectionActionHandler();
    };

    const ensureEditableSelectionPanel = () => {
        if (editableSelectionPanel?.isConnected) {
            return editableSelectionPanel;
        }

        inlineTranslate.dom?.ensureStyles?.();
        editableSelectionPanel = document.createElement('div');
        editableSelectionPanel.className = 'gesture-inline-translate-selection-panel';
        editableSelectionPanel.setAttribute('role', 'button');
        editableSelectionPanel.setAttribute('aria-live', 'polite');
        editableSelectionPanel.tabIndex = -1;

        editableSelectionPanelMeta = document.createElement('div');
        editableSelectionPanelMeta.className = 'gesture-inline-translate-selection-meta';
        editableSelectionPanelText = document.createElement('div');
        editableSelectionPanelText.className = 'gesture-inline-translate-selection-text';
        editableSelectionPanel.append(editableSelectionPanelMeta, editableSelectionPanelText);

        // Keep the user's selection in the field while they press the panel.
        const keepSelectionStable = (event) => {
            event.preventDefault();
        };

        editableSelectionPanel.addEventListener('pointerdown', keepSelectionStable);
        editableSelectionPanel.addEventListener('mousedown', keepSelectionStable);
        editableSelectionPanel.addEventListener('touchstart', keepSelectionStable, { passive: false });
        editableSelectionPanel.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            runAction(event);
        });
        editableSelectionPanel.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') runAction(event);
        });

        document.documentElement.appendChild(editableSelectionPanel);
        return editableSelectionPanel;
    };

    const setEditableSelectionPanelState = ({ mode, anchor, meta, text, title = '', ariaLabel = '', onAction }) => {
        const panel = ensureEditableSelectionPanel();
        editableSelectionActionHandler = typeof onAction === 'function' ? onAction : null;
        const actionable = !!editableSelectionActionHandler;
        panel.dataset.mode = mode;
        panel.title = title;
        panel.tabIndex = actionable ? 0 : -1;
        panel.setAttribute('aria-disabled', actionable ? 'false' : 'true');
        panel.setAttribute('aria-label', ariaLabel || title || meta || text);
        editableSelectionPanelMeta.textContent = meta;
        editableSelectionPanelMeta.style.display = meta ? 'block' : 'none';
        editableSelectionPanelText.textContent = text;
        panel.style.display = 'block';
        applyEditableSelectionPanelPosition(anchor);
    };

    inlineTranslate.editableSelectionPanel = {
        // Nothing has been sent yet: the selection only leaves the page if the user activates this.
        showEditableSelectionOffer({ anchor, onTranslate }) {
            setEditableSelectionPanelState({
                mode: 'offer',
                anchor,
                meta: 'Tiếng Việt → English · dịch trực tuyến',
                text: 'Bấm để dịch đoạn đã chọn',
                title: 'Đoạn đã chọn sẽ được gửi tới dịch vụ dịch trực tuyến khi bấm',
                ariaLabel: 'Dịch đoạn đã chọn sang tiếng Anh qua dịch vụ trực tuyến',
                onAction: onTranslate
            });
        },
        showEditableSelectionLoading(anchor) {
            setEditableSelectionPanelState({
                mode: 'loading',
                anchor,
                meta: 'Đang dịch sang tiếng Anh',
                text: 'Đang xử lý vùng bôi đen…',
                ariaLabel: 'Đang dịch sang tiếng Anh'
            });
        },
        showEditableSelectionResult({ anchor, text, onApply }) {
            setEditableSelectionPanelState({
                mode: 'result',
                anchor,
                meta: '',
                text,
                title: 'Bấm để thay đoạn đã chọn bằng bản dịch',
                ariaLabel: 'Áp dụng bản dịch vào đoạn đã chọn',
                onAction: onApply
            });
        },
        showEditableSelectionError({ anchor, message, onRetry }) {
            setEditableSelectionPanelState({
                mode: 'error',
                anchor,
                meta: onRetry ? 'Không dịch được · bấm để thử lại' : 'Không dịch được',
                text: String(message || 'Lỗi dịch tạm thời').slice(0, 140),
                ariaLabel: onRetry ? 'Không dịch được, bấm để thử lại' : 'Không dịch được',
                onAction: onRetry
            });
        },
        hideEditableSelectionPanel() {
            editableSelectionActionHandler = null;
            if (editableSelectionPanel) {
                editableSelectionPanel.style.display = 'none';
                editableSelectionPanel.dataset.mode = '';
                editableSelectionPanel.tabIndex = -1;
            }
        },
        destroyEditableSelectionPanel() {
            editableSelectionActionHandler = null;
            editableSelectionPanel?.remove?.();
            editableSelectionPanel = null;
            editableSelectionPanelMeta = null;
            editableSelectionPanelText = null;
        },
        isEventInsideEditableSelectionPanel(event) {
            if (!editableSelectionPanel?.isConnected) {
                return false;
            }
            const path = event.composedPath?.();
            if (Array.isArray(path) && path.includes(editableSelectionPanel)) {
                return true;
            }
            return event.target instanceof Node && editableSelectionPanel.contains(event.target);
        }
    };
})();
