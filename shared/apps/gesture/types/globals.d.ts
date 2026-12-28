/**
 * Ambient declarations cho namespace `GestureExtension` và các typedef
 * cấu hình dùng chung. Các type này là global, sẵn sàng cho mọi file JS
 * có `// @ts-check` mà không cần import.
 */

/// <reference path="./chrome.d.ts" />

declare global {
    interface ProviderSettings {
        enabled?: boolean;
        apiKey?: string;
        endpoint?: string;
    }

    interface TranslateServiceConfig {
        activeProvider?: string;
        fallbackEnabled?: boolean;
        fallbackProvider?: string;
        providers?: {
            google?: ProviderSettings;
            mymemory?: ProviderSettings;
            deepl?: ProviderSettings;
            [providerId: string]: ProviderSettings | undefined;
        };
    }

    interface OcrServiceConfig {
        activeProvider?: string;
        fallbackEnabled?: boolean;
        fallbackProvider?: string;
        providers?: {
            ocrspace?: ProviderSettings;
            'ocrspace-alt'?: ProviderSettings;
            [providerId: string]: ProviderSettings | undefined;
        };
    }

    interface ApiServicesConfig {
        translate?: TranslateServiceConfig;
        ocr?: OcrServiceConfig;
        [service: string]: TranslateServiceConfig | OcrServiceConfig | undefined;
    }

    interface ForumDefaultsConfig {
        enabled?: boolean;
        wide?: boolean;
        minWidth?: number;
        gap?: number;
        fadeTime?: number;
        initDelay?: number;
    }

    interface ForumHostConfig {
        enabled?: boolean;
        wide?: boolean;
        minWidth?: number;
        gap?: number;
        fadeTime?: number;
        initDelay?: number;
    }

    interface VideoFloatingLayout {
        top?: number | string;
        left?: number | string;
        width?: number | string;
        height?: number | string;
        borderRadius?: number | string;
    }

    interface GesturePressConfig {
        enabled?: boolean;
        mode?: 'fg' | 'bg' | string;
        ms?: number;
    }

    interface GestureDesktopConfig {
        enabled?: boolean;
        lpress?: GesturePressConfig;
        rclick?: { enabled?: boolean; mode?: string };
        closeTab?: { enabled?: boolean; ms?: number };
        pager?: { enabled?: boolean; hops?: number };
        /** Legacy fields — bị xóa khi applyGestureSettings chạy. */
        dblRight?: unknown;
        fastScroll?: unknown;
    }

    interface GestureMobileConfig {
        enabled?: boolean;
        lpress?: GesturePressConfig;
        closeTab?: { enabled?: boolean; ms?: number };
        edge?: { enabled?: boolean; width?: number; speed?: number; side?: 'left' | 'right' | 'both' | string };
        /** Legacy fields — bị xóa khi applyGestureSettings chạy. */
        dblTap?: unknown;
        fastScroll?: unknown;
    }

    interface GestureConfig {
        version?: number;
        /** Đánh dấu config đã qua normalize — không lưu xuống storage. */
        _isNormalized?: boolean;
        offlineTranslation?: {
            enabled?: boolean;
        };
        unblockCopy?: {
            enabled?: boolean;
            forceAll?: boolean;
        };
        googleSearch?: {
            enabled?: boolean;
        };
        videoFloating?: {
            enabled?: boolean;
            swipeLong?: number;
            swipeShort?: number;
            shortThreshold?: number;
            minSwipeDistance?: number;
            verticalTolerance?: number;
            diagonalThreshold?: number;
            realtimePreview?: boolean;
            throttle?: number;
            forwardStep?: number;
            hotkeys?: boolean;
            noticeFontSize?: number;
            backgroundSeekExcludedHosts?: string[];
            layout?: VideoFloatingLayout | null;
            /** Legacy fields — bị xóa khi normalizeConfig chạy. */
            boost?: unknown;
            boostLevel?: unknown;
            maxBoost?: unknown;
            iconPos?: unknown;
        };
        videoScreenshot?: {
            enabled?: boolean;
        };
        quickSearch?: {
            enabled?: boolean;
            enabledProviderIds?: string[];
            columns?: number;
            imageSearchEnabled?: boolean;
            selectionDelay?: number;
            imageLongPressMs?: number;
        };
        inlineTranslate?: {
            enabled?: boolean;
            provider?: string;
            selectionTranslateEnabled?: boolean;
            hotkeyEnabled?: boolean;
            hotkey?: string;
            swipeEnabled?: boolean;
            swipeDir?: string;
            swipePx?: number;
            swipeMaxDurationMs?: number;
            swipeSlopeMax?: number;
            fontScale?: number;
            mutedColor?: string;
            /** Legacy field — bị xóa khi normalizeConfig chạy. */
            dedupeSeconds?: unknown;
        };
        youtubeSubtitles?: {
            targetLang?: string;
            fontSize?: number;
            translatedFontSize?: number;
            originalColor?: string;
            translatedColor?: string;
            showOriginal?: boolean;
            containerPosition?: { x?: string; y?: string };
            containerAlignment?: string;
            containerPinned?: boolean;
            ttsEnabled?: boolean;
            ttsVoice?: string;
            ttsRate?: number;
            ttsDuckPercent?: number;
            enabled?: boolean;
            /** Legacy fields — bị xóa khi normalizeConfig chạy. */
            displayMode?: unknown;
            ttsEngine?: unknown;
            ttsEdgeVoice?: unknown;
            ttsServerUrl?: unknown;
            ttsVoiceName?: unknown;
        };
        apiServices?: ApiServicesConfig;
        forum?: {
            defaults?: ForumDefaultsConfig;
            hosts?: Record<string, ForumHostConfig>;
        };
        runtime?: {
            excludedHosts?: string[];
            popupPanelOrder?: readonly string[];
        };
        gestures?: {
            excludedHosts?: string[];
            desktop?: GestureDesktopConfig;
            mobile?: GestureMobileConfig;
        };
    }

    interface CloudflareSyncSettings {
        workerUrl: string;
        apiCode: string;
        mode: string;
        ready: boolean;
        readyProfiles: Record<string, boolean>;
        revision: number | null;
        profile: string;
        authFailed: boolean;
        mergeConflict: boolean;
        [key: string]: unknown;
    }

    interface CloudflareSyncStateModule {
        APP_ID: string;
        DEFAULT_WORKER_URL: string;
        KEYS: Record<string, string>;
        statusSuffix(revision: unknown): string;
        persistStatus(message: string, type?: string): Promise<void>;
        loadSettings(): Promise<CloudflareSyncSettings>;
        saveSettings(patch?: Partial<CloudflareSyncSettings>): Promise<CloudflareSyncSettings>;
        setAuthFailed(failed: boolean): Promise<boolean>;
        setMergeConflict(conflicted: boolean): Promise<boolean>;
        markReady(revision: unknown, profileId?: string): Promise<void>;
        consumeSkipNextConfigChange(changedConfig?: unknown): Promise<boolean>;
        markSkipNextConfigChange(config?: unknown): Promise<void>;
        fingerprintConfig(config?: unknown): string;
        loadBaseConfig(profileId?: string): Promise<any>;
        saveBaseConfig(profileId: string, config: unknown): Promise<void>;
        normalizeWorkerUrl(value: unknown): string;
        setLocal(payload: Record<string, unknown>): Promise<void>;
    }

    interface CloudflareSyncApiModule {
        pullConfig(overrideSettings?: Partial<CloudflareSyncSettings>): Promise<{ config: GestureConfig; state: any }>;
        bootstrapProfile(overrideSettings?: Partial<CloudflareSyncSettings>): Promise<{ action: string; config: GestureConfig | null; state: any }>;
        pushConfig(config: unknown, overrideSettings?: Partial<CloudflareSyncSettings>): Promise<any>;
        mergeConfigs(base: unknown, local: unknown, remote: unknown): any;
    }

    interface CloudflareSyncAutoModule {
        scheduleAutoSync(getConfig?: unknown, onStatus?: unknown): Promise<void>;
    }

    interface CloudflareSyncModule {
        DEFAULT_WORKER_URL: string;
        KEYS: Record<string, string>;
        consumeSkipNextConfigChange(changedConfig?: unknown): Promise<boolean>;
        loadSettings(): Promise<CloudflareSyncSettings>;
        saveSettings(patch?: Partial<CloudflareSyncSettings>): Promise<CloudflareSyncSettings>;
        pullConfig(overrideSettings?: Partial<CloudflareSyncSettings>): Promise<{ config: GestureConfig; state: any }>;
        pushConfig(config: unknown, overrideSettings?: Partial<CloudflareSyncSettings>): Promise<any>;
        scheduleAutoSync(getConfig?: unknown, onStatus?: unknown): Promise<void>;
        bootstrapProfile(overrideSettings?: Partial<CloudflareSyncSettings>): Promise<{ action: string; config: GestureConfig | null; state: any }>;
    }

    interface DomUtilsModule {
        sanitizeFilename(input: unknown): string;
        copyText(value: string): Promise<boolean>;
        queryAllDeep(selector: string, root?: any): any[];
        queryDeep(selector: string, root?: any): any;
    }

    interface ExtensionUiGuardModule {
        BASE_EXTENSION_UI_SELECTORS: readonly string[];
        getSelectorList(extraSelectors?: string[]): string[];
        isExtensionUiTarget(eventOrTarget: unknown, extraSelectors?: string[]): boolean;
    }

    interface FloatingElementApi {
        element: any;
        show(display?: string): void;
        hide(): void;
        setPosition(left: unknown, top: unknown): void;
        setOpacity(value: string): void;
        setBadge(text: string): void;
        destroy(): void;
    }

    interface FloatingUtilsModule {
        isNodeLike(value: unknown): boolean;
        hasStyleApi(value: unknown): boolean;
        getFloatingRoot(): HTMLElement | null;
        appendHtmlFragment(element: any, htmlContent: string): void;
        clampFixedPosition(rect: any): { left: number; top: number };
        stopFloatingEvent(event: any): void;
        createPositionStorage(storageKey: string, defaultPos?: { left: number; top: number }): { load(): Promise<any>; save(left: number, top: number): Promise<any> };
    }

    interface FloatingBehaviorModule {
        bindDragBehavior(options: any): () => void;
        bindOutsideClickGuard(options: any): () => void;
    }

    interface FloatingUIModule {
        icons: Readonly<Record<string, string>>;
        ensureSharedActionButtonStyles(): void;
        createTriggerElement(options: any): FloatingElementApi;
        createActionButton(options: any): FloatingElementApi;
        createPanelRoot(options: any): FloatingElementApi;
    }

    interface GestureViewportModule {
        clamp(value: unknown, min: unknown, max: unknown): number;
        clampFixedPosition(rect?: any): { left: number; top: number };
        fitPanelToViewport(options?: any): { left: number; top: number };
        normalizeFixedLayout(options: any): { width: string; height: string; left: string; top: string };
        parsePx(value: unknown, fallback: number): number;
    }

    interface GestureRuntimeModule {
        debounce(fn: (...args: any[]) => void, wait: number): any;
        isHttpPage(): boolean;
        isHtmlDocument(): boolean;
    }

    interface SelectionSnapshot {
        target: any;
        kind: string;
        text: string;
        start?: number;
        end?: number;
        range?: Range;
        anchor: { x: number; y: number };
        key: string;
    }

    interface SelectionQueryModule {
        isEditableTarget(element: unknown): boolean;
        getEditableTarget(node: unknown): any;
    }

    interface SelectionSnapshotModule {
        getEditableSelectionSnapshot(preferredTarget?: any): SelectionSnapshot | null;
        isSelectionSnapshotCurrent(snapshot: any): boolean;
    }

    interface SelectionModifierModule {
        replaceSelectionSnapshot(snapshot: any, nextText: string): boolean;
    }

    interface TranslateDetailedResult {
        text: string;
        translatedText: string;
        provider: string;
        sourceLanguage: string;
        targetLanguage: string;
        fallbackReason: string;
        error: string;
    }

    interface TranslateCache {
        get(key: string): any;
        set(key: string, value: any): void;
        delete(key: string): void;
        clear(): void;
    }

    interface TranslateOptions {
        cache?: TranslateCache;
        cacheTtlMs?: number;
        provider?: string;
        targetLanguage?: string;
        cleanResult?: boolean;
        offlineBudgetMs?: number;
        sourceLanguage?: string;
        signal?: AbortSignal;
    }

    interface GestureExtensionShared {
        config?: {
            STORAGE_KEY: string;
            DEFAULT_CONFIG: GestureConfig;
            DEFAULT_POPUP_PANEL_ORDER: readonly string[];
            deepClone<T>(value: T): T;
            normalizeConfig(config?: unknown): GestureConfig;
            normalizeHost(host: unknown): string;
            isHostExcluded(configOrHosts: unknown, host: string): boolean;
            setHostExcluded(config: GestureConfig, host: string, excluded: boolean): GestureConfig;
            isVideoFloatingBackgroundSeekExcluded(config: unknown, host: string): boolean;
            setVideoFloatingBackgroundSeekExcluded(config: GestureConfig, host: string, excluded: boolean): GestureConfig;
            getGestureExcludedHosts?(config: unknown): string[];
            isGestureHostExcluded(config: unknown, host: string): boolean;
            setGestureHostExcluded(config: GestureConfig, host: string, excluded: boolean): GestureConfig;
            getForumConfig(config: unknown, host?: string): ForumDefaultsConfig;
            updateForumHostConfig(config: GestureConfig, host: string, patch: ForumHostConfig): GestureConfig;
            getGestureSettings(config: unknown): Record<string, unknown>;
        };
        configUtils?: {
            deepClone<T>(value: T): T;
            mergeObjects<T>(defaults: T, incoming: unknown): T;
            clampNumber(value: unknown, fallback: number, min: number, max: number): number;
            normalizeMode(value: unknown, fallback: string): string;
            normalizeSide(value: unknown): 'left' | 'right' | 'both';
            normalizeHost(host: unknown): string;
            normalizeExcludedHosts(value: unknown): string[];
            normalizeProviderSettings(value: unknown, fallback?: ProviderSettings): ProviderSettings;
        };
        configSchema?: {
            STORAGE_KEY: string;
            DEFAULT_POPUP_PANEL_ORDER: readonly string[];
            DEFAULT_CONFIG: GestureConfig;
        };
        configNormalize?: {
            normalizeConfig(config?: unknown): GestureConfig;
        };
        storage?: {
            getLocal(keys: string | string[]): Promise<Record<string, unknown>>;
            setLocal(payload: Record<string, unknown>): Promise<void>;
            removeLocal(keys: string | string[]): Promise<void>;
            getConfig(): Promise<GestureConfig>;
            saveConfig(config: GestureConfig): Promise<GestureConfig>;
            updateConfig(updater: (draft: GestureConfig) => GestureConfig | unknown): Promise<GestureConfig>;
            saveVideoLayout(layout: VideoFloatingLayout): Promise<unknown>;
        };
        messaging?: {
            sendRuntimeMessage(
                type: string,
                payload?: unknown,
                options?: { alwaysResolve?: boolean; unwrapResult?: boolean }
            ): Promise<unknown>;
        };
        apiServices?: {
            TRANSLATE_PROVIDER_OPTIONS: readonly { id: string; label: string }[];
            OCR_PROVIDER_OPTIONS: readonly { id: string; label: string }[];
            DEFAULT_API_SERVICES: ApiServicesConfig;
            getDefaultProviderId(serviceType: string): string;
            getDefaultFallbackProviderId(serviceType: string): string;
        };
        offlineStore?: {
            MODEL_CONFIG: string;
            idbGet(key: string): Promise<unknown>;
            idbPut(key: string, buffer: unknown): Promise<void>;
            idbDelete(key: string): Promise<void>;
            sha256Hex(buffer: ArrayBuffer): Promise<string>;
            gunzipIfNeeded(buffer: ArrayBuffer, isGz: boolean): Promise<ArrayBuffer>;
            fetchBuffer(
                url: string,
                opts?: {
                    timeoutMs?: number;
                    totalTimeoutMs?: number;
                    maxBytes?: number;
                    signal?: AbortSignal;
                    onProgress?: (loaded: number, total: number) => void;
                }
            ): Promise<ArrayBuffer>;
            prepareAligned(buffer: ArrayBuffer, ModuleRef: unknown, alignment: number): unknown;
            ensureOffscreen(): Promise<void>;
            sendToEngine(type: string, payload: unknown, timeoutMs?: number): Promise<unknown>;
        };
        cloudflareSyncState?: CloudflareSyncStateModule;
        cloudflareSyncApi?: CloudflareSyncApiModule;
        cloudflareSyncAuto?: CloudflareSyncAutoModule;
        cloudflareSync?: CloudflareSyncModule;
        domUtils?: DomUtilsModule;
        extensionUiGuard?: ExtensionUiGuardModule;
        floatingUtils?: FloatingUtilsModule;
        floatingBehavior?: FloatingBehaviorModule;
        floatingUI?: FloatingUIModule;
        floatingCore?: FloatingUtilsModule & FloatingBehaviorModule & FloatingUIModule;
        viewportCore?: GestureViewportModule;
        runtime?: GestureRuntimeModule;
        langDetect?: {
            isMostlyVietnamese(text: string): boolean;
        };
        ocrCore?: {
            extractText(imageUrl: string, x: number, y: number): Promise<void>;
        };
        selectionQuery?: SelectionQueryModule;
        selectionSnapshot?: SelectionSnapshotModule;
        selectionModifier?: SelectionModifierModule;
        selectionCore?: SelectionQueryModule & SelectionSnapshotModule & SelectionModifierModule;
        tabActions?: {
            openTab(url: string, mode?: string): Promise<unknown>;
            closeCurrentTab(): Promise<unknown>;
            downloadDataUrl(url: string, filename: string): Promise<unknown>;
            captureVisibleTab(): Promise<unknown>;
        };
        toastCore?: {
            createToast(message: string, x: number, y: number, duration?: number): unknown;
        };
        touchCore?: {
            getDistance(pointA: any, pointB: any): number;
            getPrimaryPoint(event: any): { x: number; y: number } | null;
            isExtensionUiTarget(eventOrTarget: unknown, extraSelectors?: string[]): boolean;
            isTouchLikeEvent(event: any): boolean;
            preventCancelable(event: any): void;
        };
        translateCore?: {
            createMemoryCache(options?: { maxSize?: number; ttlMs?: number }): TranslateCache;
            translate(text: string, options?: TranslateOptions): Promise<string>;
            translateDetailed(text: string, options?: TranslateOptions): Promise<TranslateDetailedResult>;
        };
    }

    interface GestureExtensionNs {
        /** Optional vì các module tự khởi tạo từng phần của namespace. */
        shared?: GestureExtensionShared;
        background?: {
            SW_IMPORT_PATHS?: readonly string[];
            messageHandlers?: Record<string, (...args: unknown[]) => Promise<unknown>>;
            ocrApi?: Record<string, unknown>;
            translateApi?: Record<string, unknown>;
            apiServiceRegistry?: Record<string, unknown>;
            // background/offline-translation.js (Bergamot engine): used from
            // service-worker.js (prewarm) and message-handlers.js.
            offlineTranslation?: {
                isEnabled(): Promise<boolean>;
                isPairSupported(sourceLanguage?: string, targetLanguage?: string): boolean;
                getStatus(): Promise<unknown>;
                getLastFailure(pairKey?: string): unknown;
                prewarm(force?: boolean): Promise<unknown>;
                startDownload(): Promise<unknown>;
                removeModel(): Promise<unknown>;
                tryTranslate(request: {
                    text: string;
                    sourceLanguage?: string;
                    targetLanguage?: string;
                    budgetMs?: number;
                }): Promise<unknown>;
            };
        };
        features?: Record<string, unknown>;
        ui?: Record<string, unknown>;
        videoFloating?: Record<string, unknown>;
    }

    var GestureExtension: GestureExtensionNs;

    namespace chrome {
        namespace alarms {
            interface Alarm {
                name: string;
                scheduledTime: number;
                periodInMinutes?: number;
            }
            interface CreateAlarmInfo {
                when?: number;
                delayInMinutes?: number;
                periodInMinutes?: number;
            }
            function create(name: string, alarmInfo?: CreateAlarmInfo): void;
            function clear(name: string, callback?: (wasCleared: boolean) => void): Promise<boolean>;
            const onAlarm: {
                addListener(listener: (alarm: Alarm) => void): void;
            };
        }
    }
}

export {};
