const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");

const popupHtml = fs.readFileSync("src/popup.html", "utf8");
const popupCss = fs.readFileSync("src/popup.css", "utf8");
const popupAudioCss = [
  fs.readFileSync("src/shared/popup-kit/popup-audio.css", "utf8"),
  fs.readFileSync("src/popup.audio.css", "utf8"),
].join("\n");
const popupActions = fs.readFileSync("src/popup.actions.js", "utf8");
const popupRender = fs.readFileSync("src/popup.render.js", "utf8");
const popupBase = fs.readFileSync("src/shared/popup-kit/popup-base.css", "utf8");
const popupTokens = fs.readFileSync(
  "src/shared/popup-kit/popup-tokens.css",
  "utf8",
);

test("the popup is titled for this app", () => {
  assert.match(popupHtml, /<title>Audio &amp; PACS Controller<\/title>/);
  assert.match(popupHtml, /<h1>Audio &amp; PACS Controller<\/h1>/);
});

test("the popup loads ui-kit tokens and base before the popup shell", () => {
  const tokens = popupHtml.indexOf('href="shared/ui-kit/tokens.css"');
  const base = popupHtml.indexOf('href="shared/ui-kit/base.css"');
  const shell = popupHtml.indexOf('href="shared/popup-kit/popup-base.css"');
  const palette = popupHtml.indexOf('href="shared/popup-kit/popup-tokens.css"');
  assert.ok(tokens >= 0, "ui-kit tokens.css is linked");
  assert.ok(base > tokens, "base.css follows tokens.css");
  assert.ok(shell > base, "popup-base follows the ui-kit");
  assert.ok(palette > shell, "the popup palette follows popup-base");
  const audio = popupHtml.indexOf('href="shared/popup-kit/popup-audio.css"');
  const appAudio = popupHtml.indexOf('href="popup.audio.css"');
  assert.ok(audio > palette, "the shared audio panel follows the palette");
  assert.ok(appAudio > audio, "the app audio overrides follow the shared panel");
});

test("popup-base consumes ui-kit tokens instead of duplicating the palette", () => {
  assert.match(popupBase, /--popup-bg:\s*var\(--surface\)/);
  assert.match(popupBase, /--popup-text-primary:\s*var\(--text\)/);
  assert.match(popupBase, /--popup-accent:\s*var\(--accent\)/);
  assert.doesNotMatch(popupBase, /--popup-width/);
  assert.doesNotMatch(popupBase, /#1c1c1e|#0a84ff|rgba\(44, 44, 46/);
});

test("the shared popup palette goes through the ui-kit --app-* hooks", () => {
  assert.match(popupTokens, /--app-accent:\s*#1769e0/);
  assert.match(popupTokens, /--app-surface:\s*#f7f8fa/);
  assert.match(popupTokens, /--bg:\s*var\(--surface\)/);
  assert.match(popupTokens, /--panel:\s*var\(--surface-raised\)/);
  assert.doesNotMatch(popupTokens, /--text:\s*#/);
});

test("the volume slider keeps a visible keyboard focus ring", () => {
  assert.doesNotMatch(popupAudioCss, /outline:\s*0\s*;/);
  assert.match(
    popupAudioCss,
    /input\[type="range"\]:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/s,
  );
});

test("the segmented profile control shows focus on its visible segment", () => {
  assert.match(
    popupCss,
    /\.segment-option input\[type="radio"\]:focus-visible \+ span\s*\{[^}]*outline:\s*2px solid var\(--accent\)/s,
  );
});

test("the passphrase token row fits input + Save + Rotate on one line", () => {
  assert.match(
    popupCss,
    /\.token-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto auto/s,
  );
});

test("narrow screens drop the fixed 400px shell", () => {
  assert.match(
    popupCss,
    /@media \(max-width: 400px\)[\s\S]*?\.popup\s*\{[^}]*min-width:\s*0[^}]*width:\s*100%/,
  );
});

test("removing a site with saved sessions arms a second click and offers Undo", () => {
  assert.match(popupActions, /const REMOVE_CONFIRM_MS = 4000;/);
  assert.match(popupActions, /armedRemove/);
  assert.match(popupActions, /send\("restoreSite", undo\)/);
  assert.match(popupActions, /undo: undo\s*\?\s*\{ label: "Undo"/s);
});

test("the site card passes its Remove button to the confirm flow", () => {
  assert.match(popupRender, /removeSite\(site\.id, e\.currentTarget\)/);
});

test("the settings toggle and site input are labelled for assistive tech", () => {
  assert.match(
    popupHtml,
    /id="toggleSettings"[^>]*aria-label="Toggle settings"/,
  );
  assert.match(popupHtml, /id="toggleSettings"[^>]*aria-expanded="false"/);
  assert.match(
    popupHtml,
    /id="toggleSettings"[^>]*aria-controls="settingsView"/,
  );
  assert.match(popupHtml, /id="siteInput"[^>]*aria-label="Site URL or host"/);
});

test("status lines are polite live regions", () => {
  for (const id of ["syncVerifyStatus", "syncStatus", "status"]) {
    const tag = popupHtml.match(new RegExp(`<div[^>]*id="${id}"[^>]*>`));
    assert.ok(tag, `#${id} exists`);
    assert.match(tag[0], /role="status"/);
    assert.match(tag[0], /aria-live="polite"/);
  }
});
