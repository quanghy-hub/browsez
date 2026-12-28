(() => {
    const ext = globalThis.GestureExtension;

    const {
        updateForumHostConfig,
        setHostExcluded,
        setVideoFloatingBackgroundSeekExcluded,
        setGestureHostExcluded,
        deepClone,
        normalizeConfig
    } = ext.shared.config;
    const { collectFields, applyPatches } = ext.ui.popupFieldMap;

    // A fallback dummy from safeGetElementById is a plain object tagged 'DIV'
    // (real controls are INPUT/SELECT/TEXTAREA). A dummy must never write its
    // defaults (checked:false, value:'') over stored config on a platform build
    // that stripped that control — same guard as the forum toggle below.
    const isRealControl = (el) =>
        !!el && !(typeof el.tagName === 'string' && el.tagName.toUpperCase() === 'DIV');

    // Ghi thẳng vào gestures.desktop hoặc gestures.mobile tùy platform đang chọn
    // trong popup, thay vì merge chung như applyGestureSettings trước đây.
    const applyPlatformGestureSettings = (next, platform, els) => {
        const gestureConfig = next.gestures[platform];
        if (isRealControl(els.featureGesturesEnabled)) gestureConfig.enabled = els.featureGesturesEnabled.checked;
        gestureConfig.lpress = {
            enabled: isRealControl(els.gLpEnabled) ? els.gLpEnabled.checked : gestureConfig.lpress?.enabled,
            mode: isRealControl(els.gLpMode) ? els.gLpMode.value : gestureConfig.lpress?.mode,
            ms: isRealControl(els.gLpMs) ? Number(els.gLpMs.value) : gestureConfig.lpress?.ms
        };
        gestureConfig.closeTab = {
            enabled: isRealControl(els.gCloseTabEnabled) ? els.gCloseTabEnabled.checked : gestureConfig.closeTab?.enabled,
            ms: isRealControl(els.gCloseTabMs) ? Number(els.gCloseTabMs.value) : gestureConfig.closeTab?.ms
        };

        if (platform === 'desktop') {
            gestureConfig.rclick = {
                enabled: isRealControl(els.gRcEnabled) ? els.gRcEnabled.checked : gestureConfig.rclick?.enabled,
                mode: isRealControl(els.gRcMode) ? els.gRcMode.value : gestureConfig.rclick?.mode
            };
            gestureConfig.pager = {
                enabled: isRealControl(els.gPagerEnabled) ? els.gPagerEnabled.checked : gestureConfig.pager?.enabled,
                hops: isRealControl(els.gPagerHops) ? Number(els.gPagerHops.value) : gestureConfig.pager?.hops
            };
        } else {
            gestureConfig.edge = {
                enabled: isRealControl(els.gEdgeEnabled) ? els.gEdgeEnabled.checked : gestureConfig.edge?.enabled,
                side: isRealControl(els.gEdgeSide) ? els.gEdgeSide.value : gestureConfig.edge?.side,
                width: isRealControl(els.gEdgeWidth) ? Number(els.gEdgeWidth.value) : gestureConfig.edge?.width,
                speed: isRealControl(els.gEdgeSpeed) ? Number(els.gEdgeSpeed.value) : gestureConfig.edge?.speed
            };
        }

        delete next.gestures.desktop.dblRight;
        delete next.gestures.desktop.fastScroll;
        delete next.gestures.mobile.dblTap;
        delete next.gestures.mobile.fastScroll;
    };

    ext.ui.popupSave = {
        save: async (config, activeHost, els, storage, fieldMap, fieldMapElements) => {
            if (!config) return config;

            const platform = els.gPlatform?.value === 'mobile' ? 'mobile' : 'desktop';
            // Base snapshot the form was rendered from: the 3-way merge at write
            // time (below) keys off this to tell popup edits from external ones.
            const base = deepClone(normalizeConfig(config));
            const next = deepClone(base);
            applyPlatformGestureSettings(next, platform, els);
            let nextScoped =
                activeHost && isRealControl(els.hostBlacklistToggle)
                    ? setHostExcluded(next, activeHost, els.hostBlacklistToggle.checked)
                    : next;
            nextScoped =
                activeHost && isRealControl(els.gestureBlockHostToggle)
                    ? setGestureHostExcluded(nextScoped, activeHost, els.gestureBlockHostToggle.checked)
                    : nextScoped;
            nextScoped =
                activeHost && isRealControl(els.videoFloatingBackgroundSeekBlocked)
                    ? setVideoFloatingBackgroundSeekExcluded(nextScoped, activeHost, els.videoFloatingBackgroundSeekBlocked.checked)
                    : nextScoped;

            const patches = collectFields(fieldMap, fieldMapElements);
            applyPatches(nextScoped, patches);

            const applyApiKey = (service, selectEl, keyEl) => {
                if (!isRealControl(selectEl) || !isRealControl(keyEl)) return;
                const provider = nextScoped.apiServices[service].providers[selectEl.value];
                if (!provider) return;
                // Only write when the user actually changed the field vs the rendered base:
                // an untouched (possibly stale/masked) field must not overwrite a key that
                // changed elsewhere — the 3-way merge then takes the remote value.
                const baseProvider = base.apiServices?.[service]?.providers?.[selectEl.value];
                const typedKey = keyEl.value.trim();
                if (baseProvider && typedKey === (baseProvider.apiKey || '')) return;
                provider.apiKey = typedKey;
            };
            applyApiKey('translate', els.apiTranslateProvider, els.apiTranslateApiKey);
            applyApiKey('translate', els.apiTranslateFallbackProvider, els.apiTranslateFallbackApiKey);
            applyApiKey('ocr', els.apiOcrProvider, els.apiOcrApiKey);
            applyApiKey('ocr', els.apiOcrFallbackProvider, els.apiOcrFallbackApiKey);
            nextScoped.inlineTranslate.provider = nextScoped.apiServices.translate.activeProvider;

            nextScoped.googleSearch.enabled = nextScoped.googleSearch?.enabled !== false;
            // A dummy (stripped) provider checkbox reads checked:false and would
            // drop that provider from the list; keep its stored state instead.
            const storedProviderIds = Array.isArray(nextScoped.quickSearch?.enabledProviderIds)
                ? nextScoped.quickSearch.enabledProviderIds
                : [];
            nextScoped.quickSearch.enabledProviderIds = els.quickSearchProviderIds.filter((providerId) => {
                const input = els.quickSearchProviderInputs[providerId];
                return isRealControl(input) ? !!input.checked : storedProviderIds.includes(providerId);
            });

            let normalized = nextScoped;
            // Only a real <input> counts: on mobile the element is absent (null) and a
            // fallback dummy (tagName 'DIV') must never write enabled:false for the host.
            const hasRealForumToggle =
                !!els.featureForumEnabled &&
                (typeof els.featureForumEnabled.tagName !== 'string' || els.featureForumEnabled.tagName.toUpperCase() === 'INPUT');
            if (activeHost && hasRealForumToggle) {
                normalized = updateForumHostConfig(nextScoped, activeHost, {
                    enabled: els.featureForumEnabled.checked,
                    wide: els.forumWide.checked,
                    minWidth: Number(els.forumMinWidth.value),
                    gap: Number(els.forumGap.value),
                    fadeTime: Number(els.forumFade.value),
                    initDelay: Number(els.forumDelay.value)
                });
            }

            // Write through updateConfig so a concurrent write from another realm
            // (service worker / content / cloud pull) is detected via the storage
            // write token and we re-merge onto the latest draft instead of blindly
            // overwriting it with this stale snapshot. 3-way merge (base → local
            // popup edits, remote = latest stored): keys the popup did not change
            // take the remote value, keys it changed keep the popup value.
            // Residual limit: if a field was changed on BOTH sides since render,
            // the popup (local) value wins — same rule as cloud mergeConfigs.
            if (storage && typeof storage.updateConfig === 'function') {
                const mergeConfigs = ext.shared.cloudflareSyncApi?.mergeConfigs;
                return await storage.updateConfig((draft) => {
                    if (!mergeConfigs) return normalized;
                    const remote = normalizeConfig(draft);
                    if (JSON.stringify(remote) === JSON.stringify(base)) return normalized;
                    return normalizeConfig(mergeConfigs(base, normalized, remote));
                });
            }
            return await storage.saveConfig(normalized);
        }
    };
})();
