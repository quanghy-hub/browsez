(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});
    const selectionCore = ext.shared.selectionCore;
    const { VIETNAMESE_CHAR_PATTERN } = inlineTranslate;
    const MIN_SELECTION_CHARS = 4;
    const MAX_SELECTION_CHARS = 1800;

    // Vietnamese selected in an editable field can be translated to English and written back in place.
    // Nothing leaves the page on selection alone: the panel first offers the translation, and only an
    // explicit click / Enter sends the text to the translation provider (what users type in web apps,
    // e.g. medical or private messages, must never be uploaded just because it was highlighted).
    inlineTranslate.createEditableSelectionManager = (deps) => {
        const { getSettings, dom, hideEditableSelectionPanelRef, getEditableSelectionState } = deps;
        const translator = inlineTranslate.createTranslator({ maxSize: 120 });

        const isVietnameseSelection = (text) => VIETNAMESE_CHAR_PATTERN.test(String(text || ''));
        const translateOptions = () => ({ provider: getSettings().provider, targetLanguage: 'en' });
        const isSameSnapshot = (left, right) =>
            !!left && !!right && left.target === right.target && left.key === right.key && left.text === right.text;

        const hideEditableSelectionPanel = ({ invalidateRequest = true } = {}) => {
            const state = getEditableSelectionState();
            if (invalidateRequest) {
                state.editableSelectionRequestId += 1;
            }
            state.snapshot = null;
            state.translatedText = '';
            state.error = '';
            state.loading = false;
            dom.hideEditableSelectionPanel();
        };

        hideEditableSelectionPanelRef.current = hideEditableSelectionPanel;

        // The snapshot as it is now if the user still has the same text selected; otherwise the panel goes.
        const refreshSnapshot = (snapshot) => {
            const current = snapshot ? selectionCore.getEditableSelectionSnapshot(snapshot.target) : null;
            if (!current || !isSameSnapshot(snapshot, current)) {
                hideEditableSelectionPanel();
                return null;
            }
            getEditableSelectionState().snapshot = current;
            return current;
        };

        const applyEditableSelectionTranslation = () => {
            const { snapshot, translatedText } = getEditableSelectionState();
            if (snapshot && translatedText && selectionCore.isSelectionSnapshotCurrent(snapshot)) {
                selectionCore.replaceSelectionSnapshot(snapshot, translatedText);
            }
            hideEditableSelectionPanel();
        };

        const render = () => {
            const state = getEditableSelectionState();
            const { snapshot } = state;
            if (!snapshot) return;
            if (state.translatedText) {
                dom.showEditableSelectionResult({
                    anchor: snapshot.anchor,
                    text: state.translatedText,
                    onApply: applyEditableSelectionTranslation
                });
            } else if (state.error) {
                dom.showEditableSelectionError({ anchor: snapshot.anchor, message: state.error, onRetry: requestTranslation });
            } else if (state.loading) {
                dom.showEditableSelectionLoading(snapshot.anchor);
            } else {
                dom.showEditableSelectionOffer({ anchor: snapshot.anchor, onTranslate: requestTranslation });
            }
        };

        // Runs only on an explicit user action on the panel.
        const requestTranslation = async () => {
            const state = getEditableSelectionState();
            const snapshot = refreshSnapshot(state.snapshot);
            if (!snapshot) return;
            const sourceText = String(snapshot.text || '').trim();
            const requestId = ++state.editableSelectionRequestId;
            Object.assign(state, { loading: true, translatedText: '', error: '' });
            render();

            let translatedText = '';
            let error = '';
            try {
                translatedText = await translator.translate(sourceText, translateOptions());
            } catch (translateError) {
                error = String(translateError?.message || 'Lỗi dịch tạm thời');
            }
            if (requestId !== state.editableSelectionRequestId || !refreshSnapshot(snapshot)) return;
            state.loading = false;
            if (!error && translatedText === sourceText) {
                hideEditableSelectionPanel();
                return;
            }
            state.translatedText = error ? '' : translatedText;
            state.error = error;
            render();
        };

        const syncEditableSelectionPanel = () => {
            const state = getEditableSelectionState();
            if (state.snapshot && refreshSnapshot(state.snapshot)) render();
        };

        const evaluateEditableSelection = () => {
            const state = getEditableSelectionState();
            window.clearTimeout(state.editableSelectionTimer);

            if (!getSettings().selectionTranslateEnabled) {
                hideEditableSelectionPanel();
                return;
            }

            const snapshot = selectionCore.getEditableSelectionSnapshot();
            const sourceText = String(snapshot?.text || '').trim();
            if (
                !snapshot ||
                sourceText.length < MIN_SELECTION_CHARS ||
                sourceText.length > MAX_SELECTION_CHARS ||
                !isVietnameseSelection(sourceText)
            ) {
                hideEditableSelectionPanel();
                return;
            }

            if (isSameSnapshot(state.snapshot, snapshot)) {
                state.snapshot = snapshot;
                render();
                return;
            }

            hideEditableSelectionPanel();
            state.snapshot = snapshot;
            // A translation already fetched for this exact text is shown at once, without a request.
            const cached = translator.peek(sourceText, translateOptions());
            state.translatedText = cached && cached !== sourceText ? cached : '';
            render();
        };

        const scheduleEditableSelectionEvaluation = (delay = 220) => {
            const state = getEditableSelectionState();
            window.clearTimeout(state.editableSelectionTimer);
            state.editableSelectionTimer = window.setTimeout(() => {
                try {
                    evaluateEditableSelection();
                } catch {
                    hideEditableSelectionPanel();
                }
            }, delay);
        };

        return {
            hideEditableSelectionPanel,
            syncEditableSelectionPanel,
            applyEditableSelectionTranslation,
            evaluateEditableSelection,
            requestTranslation,
            scheduleEditableSelectionEvaluation
        };
    };
})();
