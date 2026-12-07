// Entry point nhóm test TikTok floating: chia theo kịch bản, chạy đúng thứ tự như trước
// khi tách file. Helper dùng chung nằm ở tiktok-floating-helpers.js.
module.exports = async ({ runTest, assert }) => {
    await require('./tiktok-floating-detection.test.js')({ runTest, assert });
    await require('./tiktok-floating-switcher.test.js')({ runTest, assert });
    await require('./tiktok-floating-feed-handoff.test.js')({ runTest, assert });
};
