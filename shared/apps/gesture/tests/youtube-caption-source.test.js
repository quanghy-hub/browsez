// Behaviour tests for subtitle chunking: native captions are hidden while translating, so every word the
// chunker does not return is lost for the viewer. Real caption-source.js in a vm sandbox.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const createSandbox = ({ lightContainers = [], deepContainers = [] } = {}) => {
    const calls = { light: 0, deep: 0 };
    const sandbox = {
        Date,
        document: {
            querySelectorAll: () => {
                calls.light += 1;
                return lightContainers;
            }
        },
        GestureExtension: {
            shared: {
                domUtils: {
                    queryAllDeep: () => {
                        calls.deep += 1;
                        return deepContainers;
                    }
                }
            }
        }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    for (const file of ['content/youtube-subtitles/constants.js', 'content/youtube-subtitles/caption-source.js']) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
    }
    return { captionSource: sandbox.GestureExtension.youtubeSubtitles.captionSource, calls };
};

// Plays caption frames the way caption-manager does: a changed text goes through getDisplayCaptionText,
// an unchanged one through takePendingCaptionText as time passes, and the end of speech forces a flush.
const play = (captionSource, frames) => {
    const state = {};
    captionSource.resetChunkState(state);
    let last = '';
    let now = 1_000_000;
    const shown = [];
    for (const [text, holdMs] of frames) {
        if (text !== last) {
            const chunk = captionSource.getDisplayCaptionText(text, last, state, now);
            last = text;
            if (chunk) shown.push(chunk);
        }
        for (let elapsed = 250; elapsed <= holdMs; elapsed += 250) {
            now += 250;
            const chunk = captionSource.takePendingCaptionText(text, state, now);
            if (chunk) shown.push(chunk);
        }
    }
    const tail = captionSource.takePendingCaptionText(last, state, now, { force: true });
    if (tail) shown.push(tail);
    return shown;
};

const words = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

module.exports = async ({ runTest, assert }) => {
    const { captionSource } = createSandbox();

    await runTest('youtubeSubtitles chunk: câu ngắn không dấu câu vẫn hiện, không mất từ nào', () => {
        const shown = play(captionSource, [
            ['Hi guys', 1500],
            ['Welcome back to my channel.', 1500],
            ['No way', 1000],
            ['Let me show you', 1200]
        ]);
        assert.deepEqual(shown, ['Hi guys', 'Welcome back to my channel.', 'No way', 'Let me show you']);
    });

    await runTest('youtubeSubtitles chunk: cue dài hơn 18 từ hiện nốt phần đuôi sau CAPTION_FLUSH_MS', () => {
        const long = 'This is a very long subtitle line that keeps going with many words so it exceeds the eighteen word limit by far';
        const shown = play(captionSource, [
            [long, 2000],
            ['Next line.', 1000]
        ]);
        assert.equal(shown[0].split(' ').length, 18);
        assert.deepEqual(words(shown.slice(0, 2).join(' ')), words(long), 'the tail follows the first 18 words, in order');
        assert.equal(shown[2], 'Next line.');
    });

    await runTest('youtubeSubtitles chunk: ASR cuộn khung (rơi từ đầu) không mất đuôi câu, không lặp', () => {
        const frames = [
            ['so today we are going to talk', 300],
            ['so today we are going to talk about', 300],
            ['so today we are going to talk about the history of', 300],
            ['the history of rome and why', 300],
            ['the history of rome and why it fell', 300]
        ];
        const shown = play(captionSource, frames);
        assert.deepEqual(words(shown.join(' ')), words('so today we are going to talk about the history of rome and why it fell'));
    });

    await runTest('youtubeSubtitles chunk: cue ngắn bị thay trước hạn flush được mang sang chunk sau', () => {
        const shown = play(captionSource, [
            ['Okay', 200],
            ['Now let us begin the lesson', 1000]
        ]);
        assert.deepEqual(shown, ['Okay Now let us begin the lesson']);
    });

    await runTest('youtubeSubtitles chunk: đọc phụ đề bằng light DOM, chỉ truy vấn sâu khi cần và có giới hạn tần suất', () => {
        const segment = { textContent: 'hello from the light dom' };
        const line = { querySelectorAll: () => [segment] };
        const container = { querySelectorAll: (selector) => (selector.includes('caption-visual-line') ? [line] : [segment]) };
        const light = createSandbox({ lightContainers: [container] });
        assert.equal(light.captionSource.extractCaptionTextFromDom(), 'hello from the light dom');
        assert.equal(light.calls.deep, 0, 'no shadow-DOM walk when YouTube renders captions in the light DOM');

        const empty = createSandbox();
        empty.captionSource.extractCaptionTextFromDom();
        empty.captionSource.extractCaptionTextFromDom();
        empty.captionSource.extractCaptionTextFromDom();
        assert.equal(empty.calls.deep, 1, 'the deep fallback runs at most once per interval');
    });
};
