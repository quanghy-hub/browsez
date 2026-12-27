(() => {
    const ext = globalThis.GestureExtension;
    const quickSearch = (ext.quickSearch = ext.quickSearch || {});

    quickSearch.IS_ANDROID = /Android/i.test(navigator.userAgent || '');

    quickSearch.CONFIG = Object.freeze({
        maxProviders: 10,
        textBubbleOffsetY: 36,
        imageBubbleOffsetY: 8,
        hoverDelay: 600,
        hideDelay: 220,
        minImageSidePx: 72,
        minImageAreaPx: 9000,
        minNaturalImageSidePx: 96,
        suppressSelectionMs: 900,
        selectionCleanupDelayMs: 32,
        selectionCleanupRetryMs: 180
    });

    quickSearch.DEFAULT_SETTINGS = Object.freeze({
        // Icon là favicon Google theo `domain` (ui.js tải qua background); badge chữ chỉ là fallback khi chưa tải được.
        providers: [
            { id: 'google', name: 'Google', url: 'https://www.google.com/search?q={{q}}', domain: 'google.com', badge: 'G', color: '#4285f4' },
            { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/search?q={{q}}', domain: 'perplexity.ai', badge: 'P', color: '#20808d' },
            { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/?q={{q}}', domain: 'chatgpt.com', badge: 'C', color: '#10a37f' },
            { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app?q={{q}}', domain: 'gemini.google.com', badge: '✦', color: '#8e75ff' },
            { id: 'claude', name: 'Claude', url: 'https://claude.ai/new?q={{q}}', domain: 'claude.ai', badge: 'Cl', color: '#d97757' },
            { id: 'copilot', name: 'Copilot', url: 'https://copilot.microsoft.com/?q={{q}}', domain: 'copilot.microsoft.com', badge: 'Co', color: '#0078d4' },
            { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q={{q}}', domain: 'bing.com', badge: 'B', color: '#008373' },
            { id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q={{q}}', domain: 'duckduckgo.com', badge: 'D', color: '#de5833' },
            { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/results?search_query={{q}}', domain: 'youtube.com', badge: '▶', color: '#ff0000' },
            {
                id: 'google-images',
                name: 'Ảnh Google',
                url: 'https://www.google.com/search?tbm=isch&q={{q}}',
                domain: 'google.com',
                badge: 'Im',
                color: '#34a853'
            }
        ],
        imageProviders: [
            {
                id: 'google-lens',
                name: 'Google Lens',
                url: 'https://lens.google.com/uploadbyurl?url={{img}}',
                domain: 'lens.google.com',
                badge: 'L',
                color: '#4285f4'
            },
            {
                id: 'bing-visual',
                name: 'Bing Visual',
                url: 'https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIIDP&q=imgurl:{{img}}',
                domain: 'bing.com',
                badge: 'B',
                color: '#008373'
            },
            {
                id: 'yandex-images',
                name: 'Yandex Images',
                url: 'https://yandex.com/images/search?rpt=imageview&url={{img}}',
                domain: 'yandex.com',
                badge: 'Y',
                color: '#fc3f1d'
            }
        ]
    });

    quickSearch.QUICK_GLYPHS = Object.freeze({
        copy: '⧉',
        selectAll: '⊞',
        translate: '文',
        saveImage: '↓',
        ocr: 'T',
        copyImage: '▣'
    });

    // Lone surrogates (from a split \uD83D\uDE00 pair or a hostile text node) make
    // encodeURIComponent throw URIError; drop them, keep valid surrogate pairs intact.
    quickSearch.stripLoneSurrogates = (value) => {
        const text = String(value || '');
        let result = '';
        for (let index = 0; index < text.length; index += 1) {
            const code = text.charCodeAt(index);
            if (code >= 0xd800 && code <= 0xdbff) {
                const next = text.charCodeAt(index + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    result += text[index] + text[index + 1];
                    index += 1;
                }
                continue;
            }
            if (code >= 0xdc00 && code <= 0xdfff) {
                continue;
            }
            result += text[index];
        }
        return result;
    };

    quickSearch.encodeQuery = (value) =>
        encodeURIComponent(
            quickSearch
                .stripLoneSurrogates(value)
                .trim()
                .replace(/\s+/g, ' ')
        );
    quickSearch.buildProviderUrl = (template, { text, imageUrl }) =>
        String(template || '')
            .replaceAll('{{q}}', quickSearch.encodeQuery(text || ''))
            .replaceAll('{{img}}', encodeURIComponent(quickSearch.stripLoneSurrogates(imageUrl || '')));

    // Suy diễn phần mở rộng file ảnh cho tên file tải về: ưu tiên MIME thật
    // (từ data URL / blob), sau đó đến đuôi file trên URL, cuối cùng mặc định jpg.
    const EXTENSION_BY_MIME = Object.freeze({
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif',
        'image/avif': 'avif',
        'image/svg+xml': 'svg'
    });

    quickSearch.resolveImageExtension = ({ mime = '', url = '' } = {}) => {
        const normalizedMime = String(mime || '')
            .toLowerCase()
            .split(';')[0]
            .trim();
        if (EXTENSION_BY_MIME[normalizedMime]) {
            return EXTENSION_BY_MIME[normalizedMime];
        }
        const match = String(url || '')
            .split(/[?#]/)[0]
            .match(/\.([a-z0-9]{2,5})$/i);
        if (match) {
            const candidate = match[1].toLowerCase();
            if (/^(jpe?g|png|webp|gif|avif|svg)$/.test(candidate)) {
                return candidate === 'jpeg' ? 'jpg' : candidate;
            }
        }
        return 'jpg';
    };
})();
