import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(APP_ROOT, 'popup.html'), 'utf8');
const css = fs.readFileSync(path.join(APP_ROOT, 'popup.css'), 'utf8');

test('popup: ui-kit layers load before the app stylesheet', () => {
  for (const layer of ['tokens', 'base', 'button', 'field', 'surface', 'feedback']) {
    assert.match(html, new RegExp(`popup/ui-kit/${layer}\\.css`), layer);
  }
  assert.ok(html.indexOf('popup/ui-kit/tokens.css') < html.indexOf('href="popup.css"'));
});

test('popup: keeps the reel accent through the --app-* hook', () => {
  assert.match(css, /--app-accent:\s*#f87171/);
});

test('popup: comfortable 420px desktop width and one scroll container', () => {
  assert.match(css, /width:\s*100%/);
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /min-width:\s*420px/);
  assert.match(css, /max-width:\s*440px/);
  assert.doesNotMatch(css, /(^|[^-])width:\s*400px/m);
  assert.doesNotMatch(css, /overflow-y:\s*auto/);
});

test('popup: status is a polite live region', () => {
  assert.match(html, /id="status"[^>]*role="status"/);
  assert.match(html, /aria-live="polite"/);
});

test('downloads window: ships html, css, and module script', () => {
  const dlHtml = fs.readFileSync(path.join(APP_ROOT, 'downloads.html'), 'utf8');
  const dlCss = fs.readFileSync(path.join(APP_ROOT, 'downloads.css'), 'utf8');
  assert.match(dlHtml, /href="popup\/ui-kit\/tokens\.css"/);
  assert.match(dlHtml, /src="downloads\/index\.js"/);
  assert.match(dlHtml, /class="dl-tabs"/);
  assert.doesNotMatch(dlHtml, /id="jobList"[^>]*aria-live/, 'live region must not wrap the whole job list');
  assert.match(dlCss, /\[hidden\]\s*\{\s*display:\s*none !important;/);
  assert.match(dlCss, /--app-accent:\s*#f87171/);
  assert.match(html, /id="downloadsBtn"/);
});
