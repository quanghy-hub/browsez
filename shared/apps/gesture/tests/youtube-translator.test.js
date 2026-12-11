// Translator phụ đề YouTube: cache theo ngôn ngữ đích, cờ isOffline theo provider gần nhất,
// và suy diễn ngôn ngữ nguồn từ chữ của track.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

module.exports = async ({ runTest, assert }) => {
    await runTest('youtubeSubtitles translator: đổi ngôn ngữ đích không trả bản dịch cache của ngôn ngữ cũ', async () => {
        const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
        const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
        const requests = [];
        const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
        ctx.globalThis = ctx;
        ctx.GestureExtension = {
            shared: {
                messaging: {
                    sendRuntimeMessage: async (type, payload) => {
                        requests.push(payload.targetLanguage);
                        return { translatedText: `${payload.targetLanguage}:${payload.text}` };
                    }
                }
            }
        };
        vm.runInNewContext(translateCoreSource, ctx);
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'shared/lang-detect.js'), 'utf8'), ctx);
        vm.runInNewContext(translatorSource, ctx);
        const translator = ctx.GestureExtension.youtubeSubtitles.translator;
        assert.equal((await translator.translateCaption('Hello', { targetLang: 'vi' })).text, 'vi:Hello');
        assert.equal((await translator.translateCaption('Hello', { targetLang: 'vi' })).text, 'vi:Hello');
        assert.equal(requests.length, 1);
        assert.equal((await translator.translateCaption('Hello', { targetLang: 'ja' })).text, 'ja:Hello');
        assert.equal(translator.hasCached('Hello'), true);
        translator.setTargetLanguage('vi');
        assert.equal(translator.hasCached('Hello'), false);
    });

    await runTest('youtubeSubtitles translator: isOffline theo provider của bản dịch gần nhất, đổi ngôn ngữ đích thì reset', async () => {
        const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
        const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
        const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
        ctx.globalThis = ctx;
        let provider = 'bergamot-offline';
        ctx.GestureExtension = {
            shared: {
                messaging: { sendRuntimeMessage: async (type, payload) => ({ translatedText: `dịch:${payload.text}`, provider }) }
            }
        };
        vm.runInNewContext(translateCoreSource, ctx);
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'shared/lang-detect.js'), 'utf8'), ctx);
        vm.runInNewContext(translatorSource, ctx);
        const translator = ctx.GestureExtension.youtubeSubtitles.translator;
        assert.equal(translator.isOffline(), false);
        await translator.translateCaption('Hello', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), true);
        provider = 'google';
        await translator.translateCaption('World', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), false);
        provider = 'bergamot-offline';
        await translator.translateCaption('Again', { targetLang: 'vi' });
        translator.setTargetLanguage('ja');
        assert.equal(translator.isOffline(), false);
    });

    await runTest('youtubeSubtitles translator: mặc định nguồn là tiếng Anh, trừ chữ không phải Latin hoặc đích là tiếng Anh', async () => {
        const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
        const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
        const sources = [];
        const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
        ctx.globalThis = ctx;
        ctx.GestureExtension = {
            shared: {
                messaging: {
                    sendRuntimeMessage: async (type, payload) => {
                        sources.push(payload.sourceLanguage);
                        return { translatedText: `dịch:${payload.text}` };
                    }
                }
            }
        };
        vm.runInNewContext(translateCoreSource, ctx);
        vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'shared/lang-detect.js'), 'utf8'), ctx);
        vm.runInNewContext(translatorSource, ctx);
        const translator = ctx.GestureExtension.youtubeSubtitles.translator;
        await translator.translateCaption('Hello there', { targetLang: 'vi' });
        await translator.translateCaption('Hello again', { targetLang: '' });
        await translator.translateCaption('これは日本語です', { targetLang: 'vi' });
        await translator.translateCaption('Привет, как дела', { targetLang: 'vi' });
        translator.setTargetLanguage('en');
        await translator.translateCaption('Hello there', { targetLang: 'en' });
        assert.deepEqual(sources, ['en', 'en', undefined, undefined, undefined]);
    });

    await runTest(
        'youtubeSubtitles translator: phụ đề đã bằng ngôn ngữ đích (video lồng tiếng Việt) thì không dịch, chỉ một dòng',
        async () => {
            const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
            const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
            const requests = [];
            const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
            ctx.globalThis = ctx;
            ctx.GestureExtension = {
                shared: {
                    messaging: {
                        sendRuntimeMessage: async (type, payload) => {
                            requests.push({ text: payload.text, source: payload.sourceLanguage });
                            return { translatedText: `dịch:${payload.text}` };
                        }
                    }
                }
            };
            vm.runInNewContext(translateCoreSource, ctx);
            vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'shared/lang-detect.js'), 'utf8'), ctx);
        vm.runInNewContext(translatorSource, ctx);
            const translator = ctx.GestureExtension.youtubeSubtitles.translator;
            const vietnamese = 'Cùng thiết kế, cùng cổng kết nối, cùng bàn phím, cùng thời lượng pin';

            // Chưa biết track: chữ Việt vẫn nhận ra, không gửi đi dịch (trước đây bị coi là tiếng Anh → ra chữ rác).
            const same = await translator.translateCaption(vietnamese, { targetLang: 'vi' });
            assert.equal(same.text, vietnamese);
            assert.equal(requests.length, 0);
            assert.equal(translator.getCached(vietnamese), vietnamese, 'nhớ là giống gốc để khung ẩn dòng dịch và prefetch bỏ qua');

            // Track lồng tiếng Việt: câu Latin không dấu (tên riêng, số…) cũng không dịch.
            let hint = 'vi';
            translator.setSourceLanguageProvider(() => hint);
            assert.equal((await translator.translateCaption('MacBook Pro', { targetLang: 'vi' })).text, 'MacBook Pro');
            assert.equal(requests.length, 0);

            // Track tiếng Tây Ban Nha: gửi đúng nguồn 'es', không giả định tiếng Anh.
            hint = 'es-419';
            await translator.translateCaption('Hola a todos los amigos', { targetLang: 'vi' });
            // Track tiếng Anh: nguồn 'en'.
            hint = 'en';
            await translator.translateCaption('Hello to all my friends', { targetLang: 'vi' });
            assert.deepEqual(requests, [
                { text: 'Hola a todos los amigos', source: 'es' },
                { text: 'Hello to all my friends', source: 'en' }
            ]);

            // Đích tiếng Anh, track tiếng Anh: không dịch.
            translator.setTargetLanguage('en');
            assert.equal((await translator.translateCaption('Nothing to do here', { targetLang: 'en' })).text, 'Nothing to do here');
            assert.equal(requests.length, 2);
        }
    );
};
