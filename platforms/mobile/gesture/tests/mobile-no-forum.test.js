// The mobile build does not ship the XenForo forum layout: no forum code in the content bundle, no Forum card in the
// popup, and the manifest no longer advertises it. The sources stay in the folder (shared tests load them directly).
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

module.exports = async ({ runTest, assert }) => {
  await runTest(
    "mobile build: không có forum layout trong bundle content, popup và mô tả manifest",
    () => {
      const bundle = read("dist/content-bundle.js");
      assert.ok(
        bundle.includes("content/gestures/mobile.js"),
        "bundle thật phải có gesture mobile",
      );
      assert.ok(
        !bundle.includes("content/forum/"),
        "module forum không được vào bundle",
      );
      assert.ok(
        !bundle.includes("gesture-ext-forum-styles"),
        "CSS forum không được vào bundle",
      );

      const popup = read("ui/popup/popup.html");
      for (const id of [
        "feature-forum-enabled",
        "panel-forum",
        "forum-wide",
        "forum-gap",
      ]) {
        assert.ok(
          !popup.includes(`id="${id}"`),
          `popup mobile không còn #${id}`,
        );
      }
      assert.ok(
        !popup.includes('data-panel-id="forum"'),
        "popup mobile không còn thẻ Forum",
      );

      assert.ok(!/forum/i.test(JSON.parse(read("manifest.json")).description));
      assert.ok(
        fs.existsSync(path.join(ROOT, "content/forum/layout.js")),
        "source vẫn còn để test dùng chung nạp được",
      );
    },
  );
};
