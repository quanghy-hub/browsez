(() => {
    const ext = globalThis.GestureExtension;
    const ENDPOINT = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
    const TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
    const GEC_VERSION = '1-143.0.0.0';

    // Server Edge TTS trả 403 nếu User-Agent không có "Edg/". WebSocket không tự
    // đặt được UA → ghi đè qua declarativeNetRequest session rule. Offscreen
    // document chỉ có chrome.runtime (không có DNR) nên rule do service worker
    // đăng ký, áp dụng cho mọi WebSocket của extension (kể cả trong offscreen).
    // Session rule mất khi tắt trình duyệt/cập nhật extension → nạp lại mỗi lần
    // SW thức; synthesizeWithFallback chờ rule sẵn sàng trước khi mở WebSocket.
    const DNR_RULE_ID = 91001;
    const EDGE_UA =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';

    let headerRuleReady = null;
    const ensureHeaderRule = (force = false) => {
        if (force) headerRuleReady = null;
        if (!headerRuleReady) {
            headerRuleReady = (async () => {
                const dnr = globalThis.chrome?.declarativeNetRequest;
                if (!dnr?.updateSessionRules) {
                    // Offscreen/Firefox: không có DNR. Trả về bình thường — rule do
                    // service worker đăng ký vẫn áp dụng cho WebSocket ở đây.
                    return false;
                }
                await dnr.updateSessionRules({
                    removeRuleIds: [DNR_RULE_ID],
                    addRules: [
                        {
                            id: DNR_RULE_ID,
                            priority: 1,
                            action: {
                                type: 'modifyHeaders',
                                requestHeaders: [{ header: 'User-Agent', operation: 'set', value: EDGE_UA }]
                            },
                            condition: {
                                requestDomains: ['speech.platform.bing.com'],
                                resourceTypes: ['websocket']
                            }
                        }
                    ]
                });
                return true;
            })().catch(() => {
                headerRuleReady = null;
                return false;
            });
        }
        return headerRuleReady;
    };

    const bytesToBase64 = (buffers) => {
        const total = buffers.reduce((sum, b) => sum + b.byteLength, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        buffers.forEach((b) => {
            bytes.set(new Uint8Array(b), offset);
            offset += b.byteLength;
        });
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return btoa(binary);
    };

    const escapeXml = (value) =>
        String(value ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

    class EdgeTts {
        constructor() {
            this.cache = new Map();
            this.cacheLimit = 50;
        }

        async _getGecToken() {
            // Windows file-time ticks (100ns kể từ 1601), làm tròn xuống 5 phút; hex in hoa.
            let seconds = Math.floor(Date.now() / 1000) + 11644473600;
            seconds -= seconds % 300;
            const message = `${seconds}0000000${TRUSTED_TOKEN}`;
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message));
            return Array.from(new Uint8Array(hash))
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('')
                .toUpperCase();
        }

        _synthesizeOnce(wsUrl, text, options) {
            return new Promise((resolve, reject) => {
                const ws = new WebSocket(wsUrl);
                ws.binaryType = 'arraybuffer';
                let audioChunks = [];

                ws.onopen = () => {
                    const config = JSON.stringify({
                        context: {
                            synthesis: {
                                audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' }
                            }
                        }
                    });
                    ws.send(`X-Timestamp:${new Date().toString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${config}`);

                    const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${String(options.voice).slice(0, 5)}'><voice name='${options.voice}'><prosody rate='${options.rate}' pitch='${options.pitch}'>${escapeXml(text)}</prosody></voice></speak>`;
                    ws.send(`X-RequestId:${crypto.randomUUID().replace(/-/g, '')}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${new Date().toString()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
                };

                ws.onmessage = (e) => {
                    if (e.data instanceof ArrayBuffer) {
                        const view = new DataView(e.data);
                        const headerLength = view.getUint16(0);
                        audioChunks.push(e.data.slice(headerLength + 2));
                    } else if (typeof e.data === 'string' && e.data.includes('Path:turn.end')) {
                        resolve(bytesToBase64(audioChunks));
                        ws.close();
                    }
                };

                ws.onerror = () => reject(new Error('Edge TTS connection error'));
                ws.onclose = (e) => {
                    if (audioChunks.length === 0) reject(new Error(`Edge TTS closed code=${e.code} reason=${e.reason || '-'}`));
                };
            });
        }

        async synthesize(text, options = { voice: 'vi-VN-HoaiMyNeural', rate: '+0%', pitch: '+0Hz' }) {
            const cacheKey = `${options.voice}|${options.rate}|${options.pitch}|${text}`;
            if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);

            const gec = await this._getGecToken();
            const wsUrl = `${ENDPOINT}?TrustedClientToken=${TRUSTED_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${GEC_VERSION}&ConnectionId=${crypto.randomUUID().replace(/-/g, '')}`;

            // Chờ rule UA sẵn sàng trước khi mở WebSocket. Trong service worker đây là
            // nơi đăng ký session rule; trong offscreen trả về ngay (rule do SW áp dụng).
            await ensureHeaderRule();

            let lastError;
            for (let attempt = 0; attempt < 2; attempt += 1) {
                try {
                    const audioBase64 = await this._synthesizeOnce(wsUrl, text, options);
                    const result = { audioBase64, format: 'mp3' };
                    if (this.cache.size >= this.cacheLimit) this.cache.delete(this.cache.keys().next().value);
                    this.cache.set(cacheKey, result);
                    return result;
                } catch (error) {
                    lastError = error;
                    // Handshake đóng sớm (403) thường do rule vừa đăng ký chưa kịp
                    // áp dụng → đăng ký lại và thử lại một lần.
                    await ensureHeaderRule(true);
                    await new Promise((resolve) => setTimeout(resolve, 150));
                }
            }
            throw lastError;
        }

        // Edge neural. Ưu tiên offscreen document (Chromium): WebSocket phát từ
        // service worker bị bỏ qua rule UA (crbug.com/1285664). Nơi không có
        // offscreen (Firefox MV3 event page) thì gọi Edge TRỰC TIẾP tại background
        // — event page là document context nên rule UA vẫn áp dụng. Không dùng
        // Google TTS.
        async synthesizeWithFallback(text, options) {
            const opts = options || { voice: 'vi-VN-HoaiMyNeural', rate: '+0%', pitch: '+0Hz' };
            const store = ext.shared?.offlineStore;

            if (store?.offscreenTtsSupported?.()) {
                // Đăng ký rule UA ngay trong service worker TRƯỚC khi offscreen mở
                // WebSocket, tránh race rule chưa kịp áp dụng → 403.
                await ensureHeaderRule();
                await store.ensureOffscreen?.();
                const response = await store.sendToEngine('gesture-offscreen/tts', { text, options: opts }, 20000);
                if (!response?.result?.audioBase64) {
                    throw new Error('Edge TTS: không nhận được audio');
                }
                return response.result;
            }

            // Không có offscreen (Firefox MV3 event page có DOM): Edge trực tiếp.
            if (typeof document !== 'undefined' && typeof WebSocket === 'function') {
                return this.synthesize(text, opts);
            }

            throw new Error('Thiết bị không hỗ trợ Edge TTS');
        }
    }

    ext.background = ext.background || {};
    ext.background.edgeTts = new EdgeTts();

    // Service worker tự đăng ký session rule UA khi thức dậy. Session rule mất khi
    // tắt trình duyệt/cập nhật extension nên phải nạp lại ở đây.
    if (globalThis.chrome?.declarativeNetRequest?.updateSessionRules) {
        ensureHeaderRule();
    }
})();
