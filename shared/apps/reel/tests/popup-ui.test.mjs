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

test('popup: fits a 375px window and has one scroll container', () => {
  assert.match(css, /width:\s*100%/);
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /max-width:\s*400px/);
  assert.doesNotMatch(css, /(^|[^-])width:\s*400px/m);
  assert.doesNotMatch(css, /overflow-y:\s*auto/);
});

test('popup: status is a polite live region', () => {
  assert.match(html, /id="status"[^>]*role="status"/);
  assert.match(html, /aria-live="polite"/);
});
