(() => {
    const ext = globalThis.GestureExtension;

    const OCR_IMAGE_FETCH_TIMEOUT_MS = 15000;
    const OCR_API_TIMEOUT_MS = 45000;
    // OCR chỉ cần ảnh chụp/vùng nhỏ; ảnh khổng lồ từ trang chỉ tốn băng thông và bộ nhớ.
    const OCR_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
    const OCR_MAX_REDIRECTS = 5;

    // Service worker có <all_urls>, nên imageUrl do trang gửi lên là một đường SSRF mù: nếu không chặn,
    // `<img src="http://127.0.0.1:8080/admin">` sẽ khiến extension tải trang nội bộ rồi POST byte lên
    // api.ocr.space. Chỉ nhận http(s) công cộng: mọi đích nội bộ (loopback, LAN, link-local) đều bị chặn.
    const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

    const expandIpv6Words = (rawHost) => {
        const host = rawHost.toLowerCase();
        const halves = host.split('::');
        if (halves.length > 2) return null;
        const parseSection = (section) => {
            if (!section) return [];
            const parts = section.split(':');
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

    // Địa chỉ không được trỏ tới: loopback, private (RFC1918), CGNAT, link-local (gồm cả metadata
    // 169.254.169.254), IPv6 unique-local/link-local/NAT64/discard/doc, IPv4-mapped IPv6, và các dạng số.
    const isInternalHost = (rawHost) => {
        const host = String(rawHost || '')
            .trim()
            .toLowerCase()
            .replace(/^\[|\]$/g, '')
            .replace(/\.+$/, '');
        if (!host) return true;
        if (LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.local')) return true;
        // Single-label names ("router", "nas") and intranet suffixes are never public hosts.
        if (!host.includes('.') && !host.includes(':')) return true;
        if (/\.(home|corp|lan|internal|intranet|private)$/.test(host)) return true;
        if (host.includes(':')) {
            const words = expandIpv6Words(host);
            if (!words) return true;
            if (words.every((w) => w === 0)) return true;
            if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return true;
            if ((words[0] & 0xffc0) === 0xfe80) return true;
            if ((words[0] & 0xfe00) === 0xfc00) return true;
            if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
            if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
            const isV4Mapped = words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff;
            const isNat64WellKnown = words[0] === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0);
            // 6to4 2002::/16 embeds an IPv4 in words[1..2]; a private embed is internal.
            if (words[0] === 0x2002) {
                return isInternalHost(`${words[1] >> 8}.${words[1] & 0xff}.${words[2] >> 8}.${words[2] & 0xff}`);
            }
            if (isV4Mapped || isNat64WellKnown) {
                const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
                return isInternalHost(v4);
            }
            if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 1) return true;
            return false;
        }
        // Chỉ số và dấu chấm (kể cả "127.1" hay "2130706433") đều là địa chỉ IPv4 với trình duyệt.
        if (!/^[0-9.]+$/.test(host)) return false;
        const octets = host.split('.').map(Number);
        if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
            return true;
        }
        const [a, b] = octets;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && (b === 0 || b === 168)) return true;
        if (a === 198 && (b === 18 || b === 19)) return true;
        return a >= 224;
    };

    const normalizeMimeType = (value) =>
        String(value || '')
            .split(';')[0]
            .trim()
            .toLowerCase();

    const isAllowedImageMime = (value) => {
        const mime = normalizeMimeType(value);
        return mime.startsWith('image/') && mime !== 'image/svg+xml';
    };

    // http cho ảnh công khai là chấp nhận được (nhiều site cũ vẫn serve ảnh http), nhưng đích nội bộ thì không.
    // Residual SSRF limit (mitigated, not fully fixable in a service worker): isInternalHost is
    // hostname-literal only. A public hostname resolving (DNS) to a private address, or rebinding
    // between check and connect, cannot be detected — the SW has no DNS API and fetch() cannot pin
    // the resolved IP, so an attacker hostname pointing at 127.0.0.1 remains an OCR oracle limited
    // to image bytes (already per-hop redirect-revalidated, size/mime capped). Literal/canonicalized
    // internal targets and every redirect hop are blocked before any byte is read.
    const isAllowedImageUrl = (value) => {
        let url;
        try {
            url = new URL(String(value || '').trim());
        } catch {
            return false;
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        return !isInternalHost(url.hostname);
    };

    const getFriendlyOcrError = (primaryError, fallbackError) =>
        String(fallbackError?.message || primaryError?.message || fallbackError || primaryError || 'Lỗi OCR tạm thời. Thử lại sau.');

    const getStoredConfig = () => ext.shared.storage.getConfig();

    const getProviderSettings = (config, serviceType, providerId) => {
        return config?.apiServices?.[serviceType]?.providers?.[providerId] || {};
    };

    const buildOcrEndpoint = (endpoint) => {
        const trimmed = String(endpoint || '').trim();
        if (!trimmed) return 'https://api.ocr.space/parse/image';
        let parsed;
        try {
            parsed = new URL(trimmed);
        } catch {
            throw new Error('Endpoint OCR không hợp lệ: chỉ nhận https công cộng');
        }
        if (parsed.protocol !== 'https:' || isInternalHost(parsed.hostname)) {
            throw new Error('Endpoint OCR không hợp lệ: chỉ nhận https công cộng');
        }
        return trimmed;
    };

    const readStreamWithLimit = async (body, maxBytes) => {
        const reader = body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel?.().catch(() => {});
                    throw new Error('Ảnh OCR quá lớn (giới hạn 8MB)');
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock?.();
        }
        return { chunks, total };
    };

    const fetchImageBlob = async (imageUrl) => {
        if (!isAllowedImageUrl(imageUrl)) {
            throw new Error('URL ảnh không hợp lệ: chỉ nhận http(s) công cộng');
        }
        const translateApi = ext.background.translateApi;
        let currentUrl = imageUrl;
        let res;
        for (let hop = 0; hop <= OCR_MAX_REDIRECTS; hop += 1) {
            res = await translateApi.fetchWithTimeout(
                currentUrl,
                {
                    credentials: 'omit',
                    cache: 'no-store',
                    redirect: 'manual',
                    referrerPolicy: 'no-referrer'
                },
                OCR_IMAGE_FETCH_TIMEOUT_MS,
                'OCR image fetch timed out'
            );
            if (res.status >= 300 && res.status < 400) {
                const location = res.headers?.get?.('location');
                if (!location || hop === OCR_MAX_REDIRECTS) {
                    throw new Error('URL ảnh chuyển hướng quá nhiều lần hoặc không hợp lệ');
                }
                let nextUrl;
                try {
                    nextUrl = new URL(location, currentUrl).toString();
                } catch {
                    throw new Error('URL ảnh không hợp lệ sau khi chuyển hướng');
                }
                if (!isAllowedImageUrl(nextUrl)) {
                    throw new Error('URL ảnh không hợp lệ sau khi chuyển hướng');
                }
                currentUrl = nextUrl;
                continue;
            }
            if (res.type === 'opaqueredirect') {
                throw new Error('URL ảnh chuyển hướng không được phép');
            }
            break;
        }
        if (!res.ok) {
            throw new Error(`Image fetch HTTP ${res.status}`);
        }
        // Redirect có thể hạ cánh ở địa chỉ nội bộ; kiểm tra cả URL cuối cùng trước khi đọc byte.
        if (res.url && !isAllowedImageUrl(res.url)) {
            throw new Error('URL ảnh không hợp lệ sau khi chuyển hướng');
        }
        const declaredLength = Number(res.headers?.get?.('content-length') || 0);
        if (declaredLength > OCR_MAX_IMAGE_BYTES) {
            throw new Error('Ảnh OCR quá lớn (giới hạn 8MB)');
        }
        const headerMime = normalizeMimeType(res.headers?.get?.('content-type'));
        // Missing Content-Type hay octet-stream (server ảnh generic) vẫn chấp nhận; loại non-image khác (vd text/html) bị chặn.
        if (headerMime && headerMime !== 'application/octet-stream' && !isAllowedImageMime(headerMime)) {
            throw new Error('Phản hồi không phải ảnh hợp lệ');
        }
        let blob;
        if (typeof res.body?.getReader === 'function') {
            const { chunks, total } = await readStreamWithLimit(res.body, OCR_MAX_IMAGE_BYTES);
            if (!total) {
                throw new Error('Ảnh OCR tải về rỗng');
            }
            if (typeof Blob === 'function') {
                blob = new Blob(chunks, { type: headerMime || 'application/octet-stream' });
            } else {
                const merged = new Uint8Array(total);
                let offset = 0;
                for (const chunk of chunks) {
                    merged.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                blob = {
                    type: headerMime || 'application/octet-stream',
                    size: total,
                    arrayBuffer: async () => merged.buffer
                };
            }
        } else {
            blob = await res.blob();
        }
        if (!blob || !blob.size) {
            throw new Error('Ảnh OCR tải về rỗng');
        }
        if (blob.type && normalizeMimeType(blob.type) !== 'application/octet-stream' && !isAllowedImageMime(blob.type)) {
            throw new Error('Phản hồi không phải ảnh hợp lệ');
        }
        if (blob.size > OCR_MAX_IMAGE_BYTES) {
            throw new Error('Ảnh OCR quá lớn (giới hạn 8MB)');
        }
        return blob;
    };

    const executeOcrWithProvider = async (providerId, blob, config) => {
        const ocrSettings = getProviderSettings(config, 'ocr', providerId);
        if (ocrSettings.enabled === false) {
            throw new Error(`${providerId} provider disabled`);
        }

        const apiKey = String(ocrSettings.apiKey || '').trim();
        if (!apiKey) {
            throw new Error('Thiếu API key OCR. Vào popup → API Services → OCR để nhập key của bạn.');
        }

        const translateApi = ext.background.translateApi;
        const formData = new FormData();
        formData.append('file', blob, 'image.jpg');
        formData.append('language', 'auto');
        formData.append('OCREngine', '3');
        formData.append('apikey', apiKey);

        const ocrRes = await translateApi.fetchWithTimeout(
            buildOcrEndpoint(ocrSettings.endpoint),
            {
                method: 'POST',
                // Manual: a 'follow' redirect could re-POST the image (and apikey form field)
                // to a redirected internal host. In Chromium SW a manual redirect surfaces as
                // opaqueredirect (status 0, Location hidden), so any 3xx lands as 'OCR HTTP 0'
                // below — fail-closed, but per-hop validation is impossible from the SW.
                redirect: 'manual',
                body: formData
            },
            OCR_API_TIMEOUT_MS,
            'OCR service request timed out'
        );
        if (!ocrRes.ok) {
            throw new Error(`OCR HTTP ${ocrRes.status}`);
        }

        const data = await ocrRes.json();
        if (data.IsErroredOnProcessing) {
            throw new Error(data.ErrorMessage?.[0] || 'Lỗi OCR (E201/Máy chủ)');
        }
        return {
            provider: providerId,
            text: data.ParsedResults?.[0]?.ParsedText?.trim() || ''
        };
    };

    const executeOcr = async ({ imageUrl }) => {
        const config = await getStoredConfig();
        const ocrConfig = config.apiServices.ocr;
        const requestedProvider = ocrConfig.activeProvider;
        const blob = await fetchImageBlob(imageUrl);

        try {
            return await executeOcrWithProvider(requestedProvider, blob, config);
        } catch (primaryError) {
            const fallbackProvider = ocrConfig.fallbackEnabled ? ocrConfig.fallbackProvider : '';
            if (!fallbackProvider || fallbackProvider === requestedProvider) {
                throw primaryError;
            }
            try {
                const result = await executeOcrWithProvider(fallbackProvider, blob, config);
                return {
                    ...result,
                    fallbackReason: primaryError?.message || String(primaryError)
                };
            } catch (fallbackError) {
                throw new Error(getFriendlyOcrError(primaryError, fallbackError), { cause: fallbackError });
            }
        }
    };

    ext.background = ext.background || {};
    ext.background.ocrApi = {
        executeOcr,
        isAllowedImageUrl,
        OCR_MAX_IMAGE_BYTES
    };
})();
