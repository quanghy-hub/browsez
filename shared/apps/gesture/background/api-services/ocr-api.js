(() => {
    const ext = globalThis.GestureExtension;

    const OCR_IMAGE_FETCH_TIMEOUT_MS = 15000;
    const OCR_API_TIMEOUT_MS = 45000;
    // OCR chỉ cần ảnh chụp/vùng nhỏ; ảnh khổng lồ từ trang chỉ tốn băng thông và bộ nhớ.
    const OCR_MAX_IMAGE_BYTES = 8 * 1024 * 1024;

    // Service worker có <all_urls>, nên imageUrl do trang gửi lên là một đường SSRF mù: nếu không chặn,
    // `<img src="http://127.0.0.1:8080/admin">` sẽ khiến extension tải trang nội bộ rồi POST byte lên
    // api.ocr.space. Chỉ nhận http(s) công cộng: mọi đích nội bộ (loopback, LAN, link-local) đều bị chặn.
    const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
    const isLoopbackHost = (host) => LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost');

    // Địa chỉ không được trỏ tới: loopback, private (RFC1918), CGNAT, link-local (gồm cả metadata
    // 169.254.169.254), IPv6 unique-local/link-local, và các dạng số mà trình duyệt vẫn hiểu là IPv4.
    const isInternalHost = (host) => {
        if (!host) return true;
        if (isLoopbackHost(host) || host.endsWith('.local')) return true;
        if (host.includes(':')) {
            if (host === '::' || /^(0{1,4}:){6,7}0{0,3}1$/.test(host)) return true;
            if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
            if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
            if (host.startsWith('::ffff:')) return isInternalHost(host.slice('::ffff:'.length));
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

    // http cho ảnh công khai là chấp nhận được (nhiều site cũ vẫn serve ảnh http), nhưng đích nội bộ thì không.
    const isAllowedImageUrl = (value) => {
        let url;
        try {
            url = new URL(String(value || '').trim());
        } catch {
            return false;
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        return !isInternalHost(url.hostname.toLowerCase().replace(/^\[|\]$/g, ''));
    };

    const getFriendlyOcrError = (primaryError, fallbackError) =>
        String(fallbackError?.message || primaryError?.message || fallbackError || primaryError || 'Lỗi OCR tạm thời. Thử lại sau.');

    const getStoredConfig = () => ext.shared.storage.getConfig();

    const getProviderSettings = (config, serviceType, providerId) => {
        return config?.apiServices?.[serviceType]?.providers?.[providerId] || {};
    };

    const buildOcrEndpoint = (endpoint) => endpoint || 'https://api.ocr.space/parse/image';

    const fetchImageBlob = async (imageUrl) => {
        if (!isAllowedImageUrl(imageUrl)) {
            throw new Error('URL ảnh không hợp lệ: chỉ nhận http(s) công cộng');
        }
        const translateApi = ext.background.translateApi;
        const res = await translateApi.fetchWithTimeout(
            imageUrl,
            {
                credentials: 'omit',
                cache: 'no-store',
                redirect: 'follow',
                referrerPolicy: 'no-referrer'
            },
            OCR_IMAGE_FETCH_TIMEOUT_MS,
            'OCR image fetch timed out'
        );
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
        const blob = await res.blob();
        if (!blob || !blob.size) {
            throw new Error('Ảnh OCR tải về rỗng');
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
