const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");

const popupHtml = fs.readFileSync("src/popup.html", "utf8");
const popupAudioCss = [
  fs.readFileSync("src/shared/popup-kit/popup-audio.css", "utf8"),
  fs.readFileSync("src/popup.audio.css", "utf8"),
].join("\n");

test("popup keeps compact volume controls outside session views", () => {
  const panelIndex = popupHtml.indexOf('id="audioVolumePanel"');
  assert.ok(panelIndex > 0);
  assert.ok(panelIndex < popupHtml.indexOf('id="mainView"'));
  assert.ok(panelIndex < popupHtml.indexOf('id="settingsView"'));
  assert.match(popupHtml, /id="tabVolume"[^>]+min="0"[^>]+max="200"/);
  assert.match(popupHtml, /id="domainVolume"[^>]+min="0"[^>]+max="200"/);
  assert.match(popupHtml, /id="resetTabVolume"/);
  assert.match(popupHtml, /id="resetDomainVolume"/);
  assert.match(popupHtml, /id="muteTabVolume"/);
  assert.match(popupHtml, /id="muteDomainVolume"/);
  assert.doesNotMatch(
    popupHtml,
    /audio-volume-label-row|audio-volume-slider-row/,
  );
  assert.match(popupAudioCss, /appearance: none/);
  assert.match(popupAudioCss, /::-webkit-slider-runnable-track[^}]+border: 0/s);
  assert.match(popupAudioCss, /::-webkit-slider-thumb[^}]+border: 0/s);
});
