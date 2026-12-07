// Chia nhỏ văn bản trước khi dịch: phân đoạn theo dòng/câu và chia theo giới hạn byte
// của MyMemory.
const { sandbox, toMainContext } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const { splitTranslateText } = sandbox.globalThis.GestureExtension.background.apiServiceRegistry;

    runTest('splitTranslateText: trả về mảng rỗng nếu chuỗi rỗng', () => {
        assert.deepEqual(toMainContext(splitTranslateText('')), []);
        assert.deepEqual(toMainContext(splitTranslateText(null)), []);
    });

    runTest('splitTranslateText: giữ nguyên chuỗi ngắn dưới giới hạn', () => {
        const text = 'Học đi đôi với hành.';
        assert.deepEqual(toMainContext(splitTranslateText(text, 50)), [text]);
    });

    runTest('splitTranslateText: tách phân đoạn thông minh qua dòng trống', () => {
        const p1 = 'Đoạn văn thứ nhất.';
        const p2 = 'Đoạn văn thứ hai.';
        const text = `${p1}\n\n${p2}`;
        const chunks = toMainContext(splitTranslateText(text, 20));
        assert.deepEqual(chunks, [p1, p2]);
    });

    runTest('splitTranslateText: phân tách cứng nếu từ quá dài', () => {
        const longWord = 'MộtTừSiêuSiêuDàiVượtQuáCảGiớiHạnKýTựChoPhép';
        const chunks = toMainContext(splitTranslateText(longWord, 10));
        assert.equal(chunks.length, 5);
        assert.equal(chunks.join(''), longWord);
    });

    runTest('splitTranslateTextByBytes: chia theo UTF-8 byte đúng giới hạn MyMemory', () => {
        const utils = sandbox.globalThis.GestureExtension.background.translateUtils;
        const viText = Array.from({ length: 150 }, (_, index) => `từ${index}được`).join(' ');
        const chunks = toMainContext(utils.splitTranslateTextByBytes(viText, utils.MYMEMORY_CHUNK_LIMIT_BYTES));

        assert.ok(chunks.length > 1, 'text dài phải được chia nhiều chunk');
        chunks.forEach((chunk) => {
            assert.ok(new TextEncoder().encode(chunk).length <= utils.MYMEMORY_CHUNK_LIMIT_BYTES, 'mọi chunk phải ≤ giới hạn byte');
        });
        // Nội dung không mất: nối lại (chuẩn hoá khoảng trắng) bằng text gốc
        assert.equal(chunks.join(' ').replace(/\s+/g, ' ').trim(), viText);
    });
};
