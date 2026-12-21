// @ts-check
(() => {
    const ext = globalThis.GestureExtension;
    const foundation = globalThis.BrowsezFoundation;
    const urlKit = globalThis.BrowsezUrl;

    const deepClone = (value) => (foundation?.deepClone ? foundation.deepClone(value) : JSON.parse(JSON.stringify(value)));

    const mergeObjects = (defaults, incoming) => {
        if (Array.isArray(defaults)) {
            return Array.isArray(incoming) ? incoming.slice() : defaults.slice();
        }

        if (!defaults || typeof defaults !== 'object') {
            return incoming === undefined ? defaults : incoming;
        }

        const result = {};
        const source = incoming && typeof incoming === 'object' ? incoming : {};

        for (const key of Object.keys(defaults)) {
            result[key] = mergeObjects(defaults[key], source[key]);
        }

        for (const key of Object.keys(source)) {
            if (!(key in result)) {
                result[key] = source[key];
            }
        }

        return result;
    };

    const clampNumber = (value, fallback, min, max) => {
        if (foundation?.clampNumber) {
            return foundation.clampNumber(value, fallback, min, max);
        }
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.min(max, Math.max(min, number));
    };

    const normalizeMode = (value, fallback) => (value === 'fg' || value === 'bg' ? value : fallback);
    const normalizeSide = (value) => (value === 'left' || value === 'right' || value === 'both' ? value : 'both');

    const normalizeHost = (value) => {
        if (urlKit?.normalizeHost) {
            return urlKit.normalizeHost(value);
        }
        if (typeof value !== 'string') return '';
        let host = value.trim().toLowerCase();
        if (!host) return '';
        host = host
            .replace(/^https?:\/\//, '')
            .replace(/^(\*\.)+/, '')
            .replace(/[/?#].*$/, '')
            .replace(/:\d+$/, '');
        host = host.replace(/^\.+|\.+$/g, '').replace(/\.+/g, '.');
        if (host.startsWith('www.') && host.split('.').length > 2) {
            host = host.slice(4);
        }
        if (!host || !host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) {
            return '';
        }
        return host;
    };

    const normalizeExcludedHosts = (value) => {
        if (urlKit?.normalizeExcludedHosts) {
            return urlKit.normalizeExcludedHosts(value);
        }
        const list = Array.isArray(value) ? value : [];
        return [...new Set(list.map(normalizeHost).filter(Boolean))];
    };

    const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

    /** @param {string} rawHost */
    const expandIpv6Words = (rawHost) => {
        const host = rawHost.toLowerCase();
        const halves = host.split('::');
        if (halves.length > 2) return null;
        /** @param {string} section */
        const parseSection = (section) => {
            if (!section) return [];
            const parts = section.split(':');
            /** @type {number[]} */
            const words = [];
            for (let i = 0; i < parts.length; i += 1) {
                const part = parts[i];
                if (part.includes('.')) {
                    if (i !== parts.length - 1) return null;
                    const octets = part.split('.').map(Number);
                    if (octets.length !== 4 || octets.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return null;
                    words.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
                } else {
                    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
                    words.push(parseInt(part, 16));
                }
            }
            return words;
        };
        const left = parseSection(halves[0]);
        if (!left) return null;
        if (halves.length === 1) {
            return left.length === 8 ? left : null;
        }
        const right = parseSection(halves[1]);
        if (!right) return null;
        const missing = 8 - (left.length + right.length);
        if (missing < 1) return null;
        return [...left, ...new Array(missing).fill(0), ...right];
    };

    /** @param {string} rawHost @returns {boolean} */
    const isInternalHost = (rawHost) => {
        const host = String(rawHost || '')
            .trim()
            .toLowerCase()
            .replace(/^\[|\]$/g, '')
            .replace(/\.+$/, '');
        if (!host) return true;
        if (LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.local')) return true;
        if (host.includes(':')) {
            const words = expandIpv6Words(host);
            if (!words) return true;
            const isAllZero = words.every((w) => w === 0);
            if (isAllZero) return true;
            const isLoopback = words.slice(0, 7).every((w) => w === 0) && words[7] === 1;
            if (isLoopback) return true;
            if ((words[0] & 0xffc0) === 0xfe80) return true;
            if ((words[0] & 0xfe00) === 0xfc00) return true;
            if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
            if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
            const isV4Mapped = words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff;
            const isNat64WellKnown = words[0] === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0);
            if (isV4Mapped || isNat64WellKnown) {
                const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
                return isInternalHost(v4);
            }
            if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 1) return true;
            return false;
        }
        if (!/^[0-9.]+$/.test(host)) return false;
        const octets = host.split('.').map(Number);
        if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
        const [a, b] = octets;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && (b === 0 || b === 168)) return true;
        if (a === 198 && (b === 18 || b === 19)) return true;
        return a >= 224;
    };

    /** @param {unknown} value */
    const sanitizeCustomEndpoint = (value) => {
        if (typeof value !== 'string') return '';
        const trimmed = value.trim();
        if (!trimmed) return '';
        let parsed;
        try {
            parsed = new URL(trimmed);
        } catch {
            return '';
        }
        const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
        // http chỉ mở cho loopback (dev worker/provider cục bộ); host khác vẫn bắt buộc https.
        if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(host)) return trimmed;
        if (parsed.protocol !== 'https:') return '';
        if (isInternalHost(parsed.hostname)) return '';
        return trimmed;
    };

    const normalizeProviderSettings = (value, fallback) => ({
        enabled: value?.enabled !== false,
        apiKey: typeof value?.apiKey === 'string' ? value.apiKey.trim() : fallback?.apiKey || '',
        endpoint: sanitizeCustomEndpoint(typeof value?.endpoint === 'string' ? value.endpoint : fallback?.endpoint || '')
    });

    ext.shared.configUtils = {
        deepClone,
        mergeObjects,
        clampNumber,
        normalizeMode,
        normalizeSide,
        normalizeHost,
        normalizeExcludedHosts,
        normalizeProviderSettings
    };
})();
