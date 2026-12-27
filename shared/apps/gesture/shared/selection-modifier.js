(() => {
    const ext = globalThis.GestureExtension;
    ext.shared = ext.shared || {};
    const snapshotManager = ext.shared.selectionSnapshot;

    const replaceTextControlSelection = (snapshot, nextText) => {
        const { target, start, end } = snapshot;
        const safeText = String(nextText || '');
        const nextValue = `${target.value.slice(0, start)}${safeText}${target.value.slice(end)}`;
        target.focus({ preventScroll: true });
        if (typeof target.setSelectionRange === 'function') {
            target.setSelectionRange(start, end);
        }

        // Gán value trực tiếp xoá undo stack (Ctrl+Z không hoàn tác được); insertText thì giữ lại.
        // execCommand tự bắn event input nên nhánh này không dispatch thêm.
        if (document.execCommand) {
            const inserted = document.execCommand('insertText', false, safeText);
            if (inserted && target.value === nextValue) {
                return true;
            }
            // execCommand reported success but the value differs: the page truncated the insert
            // (maxlength cap reached). Accept that result as-is — a direct value set would bypass
            // maxlength/page filters and destroy the undo stack execCommand just preserved (and
            // would fire a second, synthetic input/change on top of the browser's own event).
            // Direct-set fallback is kept for the other mismatch cases: execCommand unavailable
            // (handled below), returning false, or leaving the value untouched (existing tests).
            const maxLength = target.maxLength;
            if (inserted && typeof maxLength === 'number' && maxLength >= 0 && (target.value?.length || 0) >= maxLength) {
                return true;
            }
        }

        const maxLength = target.maxLength;
        const clampedValue =
            typeof maxLength === 'number' && maxLength >= 0 && nextValue.length > maxLength ? nextValue.slice(0, maxLength) : nextValue;
        target.value = clampedValue;
        const caret = Math.min(start + safeText.length, clampedValue.length);
        if (typeof target.setSelectionRange === 'function') {
            target.setSelectionRange(caret, caret);
        }
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    };

    const replaceContentEditableSelection = (snapshot, nextText) => {
        const { target } = snapshot;
        const safeText = String(nextText || '');
        // Chặn lần cuối range đã tách cây trước khi ghi: không chèn vào cây chết rồi báo thành công.
        const snapshotRange = snapshot.range;
        if (snapshotRange) {
            if (snapshotRange.startContainer?.isConnected === false || snapshotRange.endContainer?.isConnected === false) {
                return false;
            }
            const contains = typeof target?.contains === 'function' ? target.contains.bind(target) : null;
            if (contains && snapshotRange.startContainer && !contains(snapshotRange.startContainer)) return false;
            if (contains && snapshotRange.endContainer && !contains(snapshotRange.endContainer)) return false;
        }
        let selection = null;
        try {
            const root = target?.getRootNode?.();
            if (root && root !== document && typeof root.getSelection === 'function') selection = root.getSelection();
        } catch {
            // Shadow root không mở được selection: rơi về selection của document.
        }
        selection = selection || window.getSelection?.() || document.getSelection?.();
        if (!selection) {
            return false;
        }

        target.focus({ preventScroll: true });
        selection.removeAllRanges();
        selection.addRange(snapshot.range.cloneRange());

        if (document.execCommand) {
            const inserted = document.execCommand('insertText', false, safeText);
            if (inserted) {
                return true;
            }
        }

        if (!selection.rangeCount) {
            return false;
        }
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(safeText);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.setEndAfter(textNode);
        selection.removeAllRanges();
        selection.addRange(range);
        target.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
    };

    const replaceSelectionSnapshot = (snapshot, nextText) => {
        if (!snapshot || !String(nextText || '') || !snapshotManager.isSelectionSnapshotCurrent(snapshot)) {
            return false;
        }
        if (snapshot.kind === 'text-control') {
            return replaceTextControlSelection(snapshot, nextText);
        }
        if (snapshot.kind === 'contenteditable') {
            return replaceContentEditableSelection(snapshot, nextText);
        }
        return false;
    };

    ext.shared.selectionModifier = {
        replaceSelectionSnapshot
    };
})();
