// Kit dùng chung: selection core (editable, thay thế vùng chọn), dom utils và touch core.
const { sandbox, toMainContext } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const { selectionCore, domUtils, touchCore } = sandbox.globalThis.GestureExtension.shared;

    runTest('selectionCore: isEditableTarget nhận diện chính xác các thẻ editable', () => {
        const mockInput = Object.create(sandbox.HTMLInputElement.prototype);
        mockInput.tagName = 'INPUT';
        mockInput.type = 'text';
        assert.equal(selectionCore.isEditableTarget(mockInput), true);

        const mockButton = Object.create(sandbox.HTMLInputElement.prototype);
        mockButton.tagName = 'INPUT';
        mockButton.type = 'submit';
        assert.equal(selectionCore.isEditableTarget(mockButton), false);
    });

    runTest('selectionCore: replaceSelectionSnapshot thay đổi giá trị input chuẩn xác', () => {
        let dispatchedInput = false;
        const mockInput = Object.create(sandbox.HTMLInputElement.prototype);
        mockInput.isConnected = true;
        mockInput.value = 'Hello World';
        mockInput.selectionStart = 6;
        mockInput.selectionEnd = 11;
        mockInput.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 30, bottom: 40 });
        mockInput.focus = () => {};
        mockInput.setSelectionRange = () => {};
        mockInput.dispatchEvent = (evt) => {
            if (evt.type === 'input') dispatchedInput = true;
        };

        sandbox.document = sandbox.document || {};
        sandbox.document.activeElement = mockInput;

        const snapshot = selectionCore.getEditableSelectionSnapshot(mockInput);
        assert.ok(snapshot !== null, 'Snapshot should be generated');

        const success = selectionCore.replaceSelectionSnapshot(snapshot, 'Vietnam');
        assert.equal(success, true);
        assert.equal(mockInput.value, 'Hello Vietnam');
        assert.equal(dispatchedInput, true);
    });

    runTest('domUtils: sanitizeFilename thay thế ký tự cấm', () => {
        assert.equal(domUtils.sanitizeFilename('video: "test"? <hd>'), 'video_ _test_ _hd_');
        assert.equal(domUtils.sanitizeFilename('a<b>c:d'), 'a_b_c_d');
    });

    runTest('touchCore: getPrimaryPoint trích xuất tọa độ chính xác', () => {
        const touchEvent = { touches: [{ clientX: 150, clientY: 300 }] };
        assert.deepEqual(toMainContext(touchCore.getPrimaryPoint(touchEvent)), { x: 150, y: 300 });

        const pointerEvent = { clientX: 45, clientY: 90 };
        assert.deepEqual(toMainContext(touchCore.getPrimaryPoint(pointerEvent)), { x: 45, y: 90 });
    });

    runTest('touchCore: getDistance tính khoảng cách Euclid giữa 2 điểm', () => {
        const distance = touchCore.getDistance({ x: 0, y: 0 }, { x: 3, y: 4 });
        assert.equal(distance, 5);
    });

    runTest('touchCore: isTouchLikeEvent phân biệt touch và mouse events', () => {
        assert.equal(touchCore.isTouchLikeEvent({ touches: [] }), true);
        assert.equal(touchCore.isTouchLikeEvent({ clientX: 10 }), false);
    });
};
