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

        // Một ký tự có dấu đơn lẻ ('café', 'Pokémon') chưa đủ bằng chứng tiếng Việt để ép đích 'en':
        // cần từ mang dấu riêng của tiếng Việt (đ/ơ/ư/ạ…), stopword tiếng Việt có dấu,
        // hoặc isMostlyVietnamese khi helper có sẵn — chỉ đếm ký tự có dấu thì nhầm lẫn
        // ngoại ngữ Latinh khác ("café résumé") nên không dùng làm bằng chứng.
        const VIETNAMESE_DISTINCT_PATTERN = /[đăơưạảặẳẵằắậẩẫầấẹẻẽệểễềếịỉĩọỏộổỗồốợởỡờớụủũựửữừứỳỵỷỹ]/iu;
        const VIETNAMESE_STOPWORDS = new Set(
            'tôi bạn chào không được là có và của người này đó thì mà sẽ đã đang hơn với cho từ một các những khi'.split(' ')
        );
        const isVietnameseSelection = (text) => {
            const value = String(text || '');
            if (!VIETNAMESE_CHAR_PATTERN.test(value)) return false;
            if (ext.shared.langDetect?.isMostlyVietnamese?.(value)) return true;
            const words = (value.match(/\p{L}+/gu) || []).map((word) => word.toLowerCase());
            if (words.some((word) => VIETNAMESE_DISTINCT_PATTERN.test(word))) return true;
            if (words.some((word) => VIETNAMESE_STOPWORDS.has(word))) return true;
            // Accent count alone is not evidence: French/Spanish words ("café résumé")
            // would pass it. Require a distinct-Vietnamese marker, a stopword, or the
            // langDetect helper above (which itself requires a distinct/common marker).
            return false;
        };
        let activeController = null;
        let lastProvider = getSettings().provider;
        const abortActiveTranslation = () => {
            try {
                activeController?.abort();
            } catch {
                // AbortController của môi trường khác
            }
            activeController = null;
        };
        const translateOptions = () => ({ provider: getSettings().provider, targetLanguage: 'en' });
        const isSameSnapshot = (left, right) =>
            !!left && !!right && left.target === right.target && left.key === right.key && left.text === right.text;

        const hideEditableSelectionPanel = ({ invalidateRequest = true } = {}) => {
            const state = getEditableSelectionState();
            if (invalidateRequest) {
                state.editableSelectionRequestId += 1;
                abortActiveTranslation();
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
            abortActiveTranslation();
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            activeController = controller;
            Object.assign(state, { loading: true, translatedText: '', error: '' });
            render();

            let translatedText = '';
            let error = '';
            try {
                translatedText = await translator.translate(sourceText, {
                    ...translateOptions(),
                    ...(controller ? { signal: controller.signal } : {})
                });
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

            if (!getSettings().enabled || !getSettings().selectionTranslateEnabled) {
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

            const currentProvider = getSettings().provider;
            const providerChanged = currentProvider !== lastProvider;
            lastProvider = currentProvider;
            if (providerChanged) {
                state.editableSelectionRequestId += 1;
                abortActiveTranslation();
                state.translatedText = '';
                state.error = '';
                state.loading = false;
            }

            if (isSameSnapshot(state.snapshot, snapshot)) {
                state.snapshot = snapshot;
                if (providerChanged) {
                    const cached = translator.peek(sourceText, translateOptions());
                    state.translatedText = cached && cached !== sourceText ? cached : '';
                }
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

        const destroy = () => {
            const state = getEditableSelectionState();
            window.clearTimeout(state.editableSelectionTimer);
            state.editableSelectionTimer = 0;
            hideEditableSelectionPanel();
            translator.clear();
        };

        return {
            hideEditableSelectionPanel,
            syncEditableSelectionPanel,
            evaluateEditableSelection,
            scheduleEditableSelectionEvaluation,
            hasEditableSelectionSnapshot: () => Boolean(getEditableSelectionState().snapshot),
            destroy
        };
    };
})();
