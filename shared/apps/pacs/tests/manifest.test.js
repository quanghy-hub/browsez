const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");

const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));

test("the manifest grants no host permissions or content scripts upfront", () => {
  // Broad grants contradict the on-demand permission model and trigger
  // heavy scrutiny in Chrome Web Store review; access is requested per
  // site through optional_host_permissions instead.
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);

  assert.ok(Array.isArray(manifest.optional_host_permissions));
  for (const origin of ["http://*/*", "https://*/*"]) {
    assert.ok(
      manifest.optional_host_permissions.includes(origin),
      `optional_host_permissions should include ${origin}`,
    );
  }
});

test("programmatically injected scripts exist as extension files", () => {
  [
    "src/shared/pacs-core/content.audio.js",
    "src/shared/pacs-core/content.pacs.js",
    "src/shared/pacs-core/content.pacs-main.js",
  ].forEach((file) => {
    assert.ok(fs.existsSync(file), `${file} should exist`);
  });
});
