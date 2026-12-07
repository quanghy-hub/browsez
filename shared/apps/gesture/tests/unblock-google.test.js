// Nhóm test unblock-copy và helper Google Search. File này chỉ gom các phần theo khu vực;
// helper fake DOM dùng chung nằm ở unblock-google-helpers.js.
module.exports = async ({ runTest, assert }) => {
    await require('./unblock-copy-clipboard.test.js')({ runTest, assert });
    await require('./unblock-copy-selection.test.js')({ runTest, assert });
    await require('./unblock-copy-teardown.test.js')({ runTest, assert });
    await require('./google-search-url.test.js')({ runTest, assert });
};
