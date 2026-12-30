// Behaviour tests for the translation pipeline (language detection, providers, offline budget,
// message handler retry, translate-core cleanup). Each group loads the real source files into a
// fresh vm sandbox with a tiny fake GestureExtension, so no browser is needed.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

// Hash pin của engine Bergamot (khớp background/offline-translation.js)
const GLUE_SHA256 = 'c119d3af0995aae1747c904f8db8e49447144330e4c7bf0ace410a6a0e22edf0';
const WASM_SHA256 = '492c78592c29362ba27c22e5bf1a6a1e70af46341af4089dcffdf99cee1527dc';
const MODEL_SHA256 = '04fa6044593a404c2aa02b3096f203880852df6f8f41e5eb966ed9f2b4366737';
const LEX_SHA256 = '18116817fcd3d24dcdfd97cb57e9e60472800dae3b8a007f6f36d61d645f699c';
const VOCAB_SHA256 = '76daa9a49e393e50c865c889290e4dc36e9453e5e1ec9df7b9f3bc39ea782537';

// Stub "model sẵn sàng": mỗi file IDB một marker riêng để sha256Hex giả lập trả
// đúng pin của file đó — verifyInstalledPins kiểm cả model/lex/vocab, không chỉ engine.
const readyIdbGet = async (key) => {
    if (key === 'engine.glue') return 'glue';
    if (key === 'engine.wasm') return new Uint8Array([7]);
    if (key.endsWith(':model')) return new Uint8Array([1]);
    if (key.endsWith(':lex')) return new Uint8Array([2]);
    if (key.endsWith(':vocab')) return new Uint8Array([3]);
    return new Uint8Array([1]);
};
const readySha256Hex = async (bytes) => {
    if (typeof bytes === 'string') return GLUE_SHA256;
    const first = bytes && bytes[0];
    if (first === 1) return MODEL_SHA256;
    if (first === 2) return LEX_SHA256;
    if (first === 3) return VOCAB_SHA256;
    if (first === 7) return WASM_SHA256;
    return GLUE_SHA256;
};

const loadScripts = (relativePaths, { globals = {}, shared = {} } = {}) => {
    const ext = { background: {}, shared };
    const sandbox = vm.createContext({
        GestureExtension: ext,
        console,
        URL,
        TextEncoder,
        TextDecoder,
        AbortController,
        setTimeout,
        clearTimeout,
        ...globals
    });
    relativePaths.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
    return { ext, sandbox };
};

const loadOfflineTranslation = ({ store = {}, offscreen = null, shared = {} } = {}) => {
    const offlineStore = {
        MODEL_CONFIG: {},
        idbGet: async () => null,
        idbPut: async () => {},
        idbDelete: async () => {},
        sha256Hex: async () => '',
        gunzipIfNeeded: async (buffer) => buffer,
        fetchBuffer: async () => new ArrayBuffer(0),
        prepareAligned: () => null,
        ensureOffscreen: async () => {},
        sendToEngine: async () => ({ ok: false }),
        ...store
    };
    const { ext } = loadScripts(['background/offline-translation.js'], {
        shared: { offlineStore, ...shared },
        globals: {
            chrome: {
                storage: { local: { get: async () => ({}), set: async () => {} } },
                runtime: { sendMessage: () => Promise.resolve(), getURL: (p) => `chrome-extension://test/${p}` },
                offscreen
            }
        }
    });
    return ext.background.offlineTranslation;
};

module.exports = async ({ runTest, assert }) => {
    // ============================================================================
    // 1. Nhận diện ngôn ngữ (translate-utils)
    // ============================================================================
    const { ext: utilsExt } = loadScripts(['shared/lang-detect.js', 'background/api-services/translate-utils.js']);
    const utils = utilsExt.background.translateUtils;

    await runTest('detectTargetLanguage: câu tiếng Anh có tên riêng tiếng Việt vẫn dịch sang tiếng Việt', () => {
        assert.equal(utils.detectTargetLanguage('The capital Hà Nội has about eight million people.'), 'vi');
        assert.equal(utils.detectTargetLanguage('Café culture in Paris'), 'vi');
        assert.equal(utils.detectTargetLanguage('Pokémon'), 'vi');
    });

    await runTest('detectTargetLanguage: văn bản tiếng Việt được dịch sang tiếng Anh', () => {
        assert.equal(utils.detectTargetLanguage('Xin chào bác sĩ'), 'en');
        assert.equal(utils.detectTargetLanguage('Bệnh nhân giảm 50% triệu chứng'), 'en');
        assert.equal(utils.detectTargetLanguage('Tôi đi học'), 'en');
        assert.equal(utils.detectTargetLanguage('anh ơi'), 'en');
        assert.equal(utils.detectTargetLanguage('Hà Nội'), 'en');
    });

    await runTest('isMostlyVietnamese: tiếng Pháp có dấu không bị coi là tiếng Việt', () => {
        assert.equal(utils.isMostlyVietnamese('Crème brûlée à la française'), false);
        assert.equal(utils.isMostlyVietnamese(''), false);
        assert.equal(utils.isMostlyVietnamese('Bệnh nhân giảm 50% triệu chứng'), true);
    });

    await runTest('detectSourceLanguage: tiếng Pháp và tiếng Nhật trả về auto, không gán en', () => {
        assert.equal(utils.detectSourceLanguage("Bonjour, comment ça va aujourd'hui mon ami ?", 'vi'), 'auto');
        assert.equal(utils.detectSourceLanguage('東京は日本の首都です', 'vi'), 'auto');
    });

    await runTest('detectSourceLanguage: câu tiếng Anh ngắn gọn, ít từ chức năng vẫn là en (để đi đường offline)', () => {
        assert.equal(utils.detectSourceLanguage('Researchers say new scanners detect tumors earlier', 'vi'), 'en');
        assert.equal(utils.detectSourceLanguage('Doctors could soon predict outcomes with simple imaging scores', 'vi'), 'en');
        assert.equal(utils.detectSourceLanguage('Esta es una frase corta en español que debe ir online', 'vi'), 'auto');
    });

    await runTest('detectSourceLanguage: nhận diện đúng tiếng Anh và tiếng Việt', () => {
        assert.equal(utils.detectSourceLanguage('The weather is nice today', 'vi'), 'en');
        assert.equal(utils.detectSourceLanguage('Hello', 'vi'), 'en');
        assert.equal(utils.detectSourceLanguage('Xin chào bác sĩ', 'en'), 'vi');
    });

    // ============================================================================
    // 2. Provider: DeepL và MyMemory với nguồn 'auto'
    // ============================================================================
    const { ext: providersExt, sandbox: providersSandbox } = loadScripts([
        'shared/lang-detect.js',
        'background/api-services/translate-utils.js',
        'background/api-services/translate-providers.js'
    ]);
    const providers = providersExt.background.translateProviders;
    let sentRequest = null;
    const stubFetch = (responseBody) => {
        providersSandbox.fetch = async (url, options = {}) => {
            sentRequest = { url: String(url), body: options.body ? JSON.parse(options.body) : null };
            return { ok: true, status: 200, json: async () => responseBody };
        };
    };

    await runTest('DeepL: nguồn auto thì bỏ source_lang khỏi body để DeepL tự nhận diện', async () => {
        stubFetch({ translations: [{ text: 'Xin chào' }] });
        const translated = await providers.translateWithDeepL('Hello', 'auto', 'vi', { apiKey: 'test-key' });
        assert.equal(translated, 'Xin chào');
        assert.equal(sentRequest.body.target_lang, 'VI');
        assert.equal('source_lang' in sentRequest.body, false);
    });

    await runTest('DeepL: nguồn đã biết thì gửi source_lang viết hoa', async () => {
        stubFetch({ translations: [{ text: 'Hello' }] });
        await providers.translateWithDeepL('Xin chào', 'vi', 'en', { apiKey: 'test-key' });
        assert.equal(sentRequest.body.source_lang, 'VI');
        assert.equal(sentRequest.body.target_lang, 'EN');
    });

    await runTest('MyMemory: nguồn auto dùng langpair en|vi', async () => {
        stubFetch({ responseData: { translatedText: 'Xin chào' } });
        const translated = await providers.translateWithMyMemoryChunk('Hello', 'auto', 'vi', {});
        assert.equal(translated, 'Xin chào');
        assert.equal(new URL(sentRequest.url).searchParams.get('langpair'), 'en|vi');
    });

    // ============================================================================
    // 3. translate-core: cleanResult, offlineBudgetMs, thông báo lỗi
    // ============================================================================
    const { ext: coreExt } = loadScripts(['shared/translate-core.js']);
    const core = coreExt.shared.translateCore;
    let lastPayload = null;
    let reply = {};
    coreExt.shared.messaging = {
        sendRuntimeMessage: async (type, payload) => {
            lastPayload = payload;
            return reply;
        }
    };

    await runTest('cleanResult: giữ nguyên dấu câu, %, C# và ngoặc kép', async () => {
        reply = { translatedText: '- Bạn có khỏe không?' };
        const question = await core.translateDetailed('Are you well?', { cleanResult: true });
        assert.equal(question.translatedText, '- Bạn có khỏe không?');

        reply = { translatedText: '  "Giá tăng 50%" và C# ' };
        const mixed = await core.translateDetailed('Price up 50% and C#', { cleanResult: true });
        assert.equal(mixed.translatedText, '"Giá tăng 50%" và C#');
    });

    await runTest('cleanResult: vẫn cắt khoảng trắng và ký tự vô hình ở hai đầu, gộp dòng trống thừa', async () => {
        reply = { translatedText: '\u200B\uFEFF Xin chào? \u200D' };
        const edges = await core.translateDetailed('Hi?', { cleanResult: true });
        assert.equal(edges.translatedText, 'Xin chào?');

        reply = { translatedText: 'Dòng một\n\n\n\n- Dòng hai?\n' };
        const lines = await core.translateDetailed('Line one\n\n\n\n- Line two?', { cleanResult: true });
        assert.equal(lines.translatedText, 'Dòng một\n\n- Dòng hai?');
    });

    await runTest('translateDetailed: offlineBudgetMs đi kèm payload gửi xuống background', async () => {
        reply = { translatedText: 'Xin chào' };
        await core.translateDetailed('Hello', { targetLanguage: 'vi', offlineBudgetMs: 800 });
        assert.equal(lastPayload.offlineBudgetMs, 800);

        await core.translateDetailed('Hello', { targetLanguage: 'vi' });
        assert.equal('offlineBudgetMs' in lastPayload, false);
    });

    await runTest('translateDetailed: báo lỗi tiếng Việt có dấu khi không có bản dịch', async () => {
        reply = {};
        const result = await core.translateDetailed('Hello', {});
        assert.equal(result.error, 'Không có nội dung dịch trả về');
    });

    // ============================================================================
    // 4. Offline: chỉ en→vi có model, budget được kẹp
    // ============================================================================
    await runTest('offline: chỉ cặp en→vi có model, auto hoặc vi→en đi online', () => {
        const offline = loadOfflineTranslation();
        assert.equal(offline.isPairSupported('en', 'vi'), true);
        assert.equal(offline.isPairSupported('auto', 'vi'), false);
        assert.equal(offline.isPairSupported('vi', 'en'), false);
    });

    await runTest('offline: tryTranslate dùng budgetMs (kẹp tối thiểu 300ms), không truyền thì mặc định 1200ms', async () => {
        const offline = loadOfflineTranslation({
            store: {
                // Engine pass kiểm hash pin: glue (chuỗi 4 byte) và wasm (1 byte)
                idbGet: readyIdbGet,
                sha256Hex: readySha256Hex,
                sendToEngine: async (type) => {
                    if (type === 'offline-engine/load') {
                        return { ok: true };
                    }
                    await new Promise((resolve) => setTimeout(resolve, 600));
                    return { text: 'Xin chào' };
                }
            },
            offscreen: { createDocument: async () => {} }
        });
        const params = { text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' };
        assert.equal(await offline.tryTranslate({ ...params, budgetMs: 1 }), null, 'budget 1ms bị kẹp lên 300ms nên engine 600ms hết giờ');
        assert.equal(await offline.tryTranslate(params), 'Xin chào', 'không truyền budget thì dùng 1200ms');
    });

    await runTest('offline: nạp engine nằm ngoài ngân sách dịch, budget nhỏ vẫn dịch được', async () => {
        const offline = loadOfflineTranslation({
            store: {
                idbGet: readyIdbGet,
                sha256Hex: readySha256Hex,
                sendToEngine: async (type) => {
                    if (type === 'offline-engine/load') {
                        await new Promise((resolve) => setTimeout(resolve, 600));
                        return { ok: true };
                    }
                    return { text: 'Xin chào' };
                }
            },
            offscreen: { createDocument: async () => {} }
        });
        const params = { text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' };
        assert.equal(await offline.tryTranslate({ ...params, budgetMs: 1 }), 'Xin chào', 'load chậm không ăn vào budget dịch');
        assert.equal(offline.getLastFailure(), null);
    });

    await runTest('offline: lỗi nạp engine và chưa sẵn sàng được ghi lại lý do thay vì nuốt im lặng', async () => {
        const failing = loadOfflineTranslation({
            store: {
                idbGet: readyIdbGet,
                sha256Hex: readySha256Hex,
                sendToEngine: async (type) => {
                    if (type === 'offline-engine/load') {
                        throw new Error('engine sập');
                    }
                    return { text: 'Xin chào' };
                }
            },
            offscreen: { createDocument: async () => {} }
        });
        const params = { text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' };
        assert.equal(await failing.tryTranslate(params), null);
        assert.equal(failing.getLastFailure().reason, 'load-failed');
        assert.match(failing.getLastFailure().message, /engine sập/);

        const notReady = loadOfflineTranslation();
        assert.equal(await notReady.tryTranslate(params), null);
        assert.equal(notReady.getLastFailure().reason, 'not-ready');
    });

    await runTest('offline: prewarm chỉ nạp engine khi offline bật và model sẵn sàng', async () => {
        const readyStore = (calls) => ({
            idbGet: readyIdbGet,
            sha256Hex: readySha256Hex,
            sendToEngine: async (type) => {
                calls.push(type);
                return { ok: true, text: 'Xin chào' };
            }
        });

        const callsOn = [];
        const enabled = loadOfflineTranslation({
            store: readyStore(callsOn),
            offscreen: { createDocument: async () => {} },
            shared: { storage: { getConfig: async () => ({ offlineTranslation: { enabled: true } }) } }
        });
        assert.equal(await enabled.prewarm(), true);
        assert.deepEqual(callsOn, ['offline-engine/load']);

        const callsOff = [];
        const disabled = loadOfflineTranslation({
            store: readyStore(callsOff),
            offscreen: { createDocument: async () => {} },
            shared: { storage: { getConfig: async () => ({ offlineTranslation: { enabled: false } }) } }
        });
        assert.equal(await disabled.prewarm(), false);
        assert.deepEqual(callsOff, []);
    });

    // ============================================================================
    // 5. handleTranslateText: budget tới offline và thử lại chiều ngược lại
    // ============================================================================
    const handlerChrome = {};
    const { ext: handlerExt } = loadScripts(['background/message-handlers.js'], { globals: { chrome: handlerChrome } });
    const { handleTranslateText } = handlerExt.background.messageHandlers;

    await runTest('handleTranslateText: offlineBudgetMs được truyền tới tryTranslate', async () => {
        let budgetSeen = null;
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async () => {
                throw new Error('không được gọi khi offline đã có kết quả');
            }
        };
        handlerExt.background.offlineTranslation = {
            isPairSupported: () => true,
            isEnabled: async () => true,
            tryTranslate: async ({ budgetMs }) => {
                budgetSeen = budgetMs;
                return 'Xin chào';
            }
        };
        const res = await handleTranslateText({ text: 'Hello', sourceLanguage: 'en', offlineBudgetMs: 2500 });
        assert.equal(budgetSeen, 2500);
        assert.equal(res.result.provider, 'bergamot-offline');
        assert.equal(res.result.translatedText, 'Xin chào');
    });

    await runTest('handleTranslateText: nguồn lấy từ chrome.i18n.detectLanguage; không chắc thì dùng luật thủ công', async () => {
        const sources = [];
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async () => ({ provider: 'google', translatedText: 'Dịch online' })
        };
        handlerExt.background.translateApi = { detectSourceLanguage: () => 'en' };
        handlerExt.background.offlineTranslation = {
            isPairSupported: (source) => {
                sources.push(source);
                return false;
            },
            isEnabled: async () => true,
            tryTranslate: async () => null
        };
        try {
            const detect = (languages, isReliable = true) => ({ i18n: { detectLanguage: async () => ({ isReliable, languages }) } });
            handlerChrome.i18n = detect([{ language: 'fr', percentage: 98 }]).i18n;
            await handleTranslateText({ text: 'Bonjour, comment allez-vous aujourd’hui ?' });
            handlerChrome.i18n = detect([{ language: 'zh-CN', percentage: 90 }]).i18n;
            await handleTranslateText({ text: '今天天气很好我们去公园散步吧' });
            handlerChrome.i18n = detect([{ language: 'en', percentage: 99 }]).i18n;
            await handleTranslateText({ text: 'Researchers say new scanners detect tumors earlier' });
            handlerChrome.i18n = detect([{ language: 'fr', percentage: 40 }], false).i18n;
            await handleTranslateText({ text: 'Researchers say new scanners detect tumors earlier' });
            handlerChrome.i18n = {
                detectLanguage: async () => {
                    throw new Error('không hỗ trợ');
                }
            };
            await handleTranslateText({ text: 'Researchers say new scanners detect tumors earlier' });
            handlerChrome.i18n = detect([{ language: 'en', percentage: 99 }]).i18n;
            await handleTranslateText({ text: 'Hello' });
        } finally {
            delete handlerChrome.i18n;
            delete handlerExt.background.translateApi;
        }
        assert.deepEqual(sources, ['fr', 'zh', 'en', 'en', 'en', 'en']);
    });

    await runTest('handleTranslateText: kết quả giống input khi tự chọn chiều thì thử chiều ngược lại đúng một lần', async () => {
        const calls = [];
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async ({ targetLanguage }) => {
                calls.push(targetLanguage);
                return targetLanguage === 'en'
                    ? { provider: 'mymemory', translatedText: 'Hello', sourceLanguage: 'fr' }
                    : { provider: 'google', translatedText: 'Bonjour' };
            }
        };
        delete handlerExt.background.offlineTranslation;
        const res = await handleTranslateText({ text: 'Bonjour' });
        assert.deepEqual(calls, ['vi', 'en']);
        assert.equal(res.ok, true);
        assert.equal(res.result.translatedText, 'Hello');
        assert.equal(res.result.targetLanguage, 'en');
        assert.equal(res.result.provider, 'mymemory');
        assert.equal(res.result.sourceLanguage, 'fr');
    });

    await runTest('handleTranslateText: có targetLanguage truyền vào thì không tự thử lại', async () => {
        const calls = [];
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'en',
            executeTranslate: async ({ targetLanguage }) => {
                calls.push(targetLanguage);
                return { provider: 'google', translatedText: 'Bonjour' };
            }
        };
        const res = await handleTranslateText({ text: 'Bonjour', targetLanguage: 'vi' });
        assert.deepEqual(calls, ['vi']);
        assert.equal(res.result.translatedText, 'Bonjour');
        assert.equal(res.result.targetLanguage, 'vi');
    });

    await runTest('handleTranslateText: lỗi khi thử lại thì giữ kết quả lần đầu', async () => {
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async ({ targetLanguage }) => {
                if (targetLanguage === 'en') {
                    throw new Error('provider down');
                }
                return { provider: 'google', translatedText: 'Bonjour' };
            }
        };
        const res = await handleTranslateText({ text: 'Bonjour' });
        assert.equal(res.ok, true);
        assert.equal(res.result.translatedText, 'Bonjour');
        assert.equal(res.result.targetLanguage, 'vi');
    });

    await runTest('handleTranslateText: provider online lỗi thì thử lại offline một lần trước khi báo lỗi', async () => {
        let offlineCalls = 0;
        handlerExt.background.offlineTranslation = {
            isPairSupported: () => true,
            isEnabled: async () => true,
            getLastFailure: () => ({ reason: 'load-failed', message: 'engine sập' }),
            tryTranslate: async () => {
                offlineCalls += 1;
                return offlineCalls === 1 ? null : 'Xin chào';
            }
        };
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async () => {
                throw new Error('Google Translate đang tạm khóa, thử lại sau 99s');
            }
        };
        const res = await handleTranslateText({ text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' });
        assert.equal(offlineCalls, 2, 'offline được thử lại sau khi online lỗi');
        assert.equal(res.result.provider, 'bergamot-offline');
        assert.equal(res.result.translatedText, 'Xin chào');
        assert.match(res.result.fallbackReason, /tạm khóa/);
    });

    await runTest('handleTranslateText: offline trượt thì kết quả online kèm lý do offline', async () => {
        handlerExt.background.offlineTranslation = {
            isPairSupported: () => true,
            isEnabled: async () => true,
            getLastFailure: () => ({ reason: 'load-failed', message: 'engine sập' }),
            tryTranslate: async () => null
        };
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async () => ({ provider: 'google', translatedText: 'Xin chào' })
        };
        const res = await handleTranslateText({ text: 'Hello', sourceLanguage: 'en', targetLanguage: 'vi' });
        assert.equal(res.result.provider, 'google');
        assert.equal(res.result.fallbackReason, 'offline: load-failed');
    });

    await runTest('handleTranslateText: offline trả trùng input thì không flip sang online', async () => {
        let onlineCalls = 0;
        handlerExt.background.offlineTranslation = {
            isPairSupported: () => true,
            isEnabled: async () => true,
            getLastFailure: () => null,
            tryTranslate: async () => 'Hello'
        };
        handlerExt.background.apiServiceRegistry = {
            detectTargetLanguage: () => 'vi',
            executeTranslate: async () => {
                onlineCalls += 1;
                return { provider: 'google', translatedText: 'Xin chào' };
            }
        };
        const res = await handleTranslateText({ text: 'Hello', sourceLanguage: 'en' });
        assert.equal(onlineCalls, 0, 'offline đã cho kết quả thì không gọi online');
        assert.equal(res.result.provider, 'bergamot-offline');
        assert.equal(res.result.translatedText, 'Hello');
    });
};
