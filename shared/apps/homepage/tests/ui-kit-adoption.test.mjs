/**
 * Pins the UI-kit adoption of the homepage app: the kit loads before the app
 * CSS, the GitHub palette is mapped through the --app-* hooks, and the CSS
 * regressions from the audit stay fixed. Plain node: reads the shipped files.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const readCss = (file) =>
  fs.readFileSync(new URL(`../src/newtab/${file}`, import.meta.url), 'utf8');
const readHtml = (file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

test('newtab loads the kit before its own CSS (tokens, base, then primitives)', () => {
  const html = readHtml('newtab/index.html');
  const tokens = html.indexOf('../shared/ui-kit/tokens.css');
  const base = html.indexOf('../shared/ui-kit/base.css');
  const feedback = html.indexOf('../shared/ui-kit/feedback.css');
  const app = html.indexOf('href="index.css"');

  assert.ok(tokens !== -1, 'tokens.css must be linked');
  assert.ok(base !== -1, 'base.css must be linked');
  assert.ok(feedback !== -1, 'feedback.css is used through [role="status"]');
  assert.ok(tokens < base, 'tokens.css must load before base.css');
  assert.ok(base < feedback, 'base.css must load before the primitives');
  assert.ok(feedback < app, 'the kit must load before the app CSS');
});

test('popup loads tokens and base and keeps no hard-coded colour', () => {
  const html = readHtml('popup/popup.html');
  const tokens = html.indexOf('../shared/ui-kit/tokens.css');
  const base = html.indexOf('../shared/ui-kit/base.css');

  assert.ok(tokens !== -1, 'tokens.css must be linked');
  assert.ok(base !== -1, 'base.css must be linked');
  assert.ok(tokens < base, 'tokens.css must load before base.css');
  assert.doesNotMatch(html, /color:\s*#444/, 'the popup text colour comes from the tokens');
});

test('index.css maps the GitHub palette through the kit hooks', () => {
  const css = readCss('index.css');
  const palette = {
    '--app-surface': '#0d1117',
    '--app-surface-raised': '#161b22',
    '--app-text': '#e6edf3',
    '--app-text-muted': '#8b949e',
    '--app-accent': '#58a6ff',
    '--app-accent-strong': '#1f6feb'
  };
  for (const [hook, value] of Object.entries(palette)) {
    assert.match(css, new RegExp(`${hook}:\\s*${value}`), `${hook} must stay ${value}`);
  }
});

test('the app does not re-declare the focus ring base.css ships', () => {
  assert.doesNotMatch(readCss('index.css'), /outline:\s*2px solid/);
});

test('the skeleton pulse is left to base.css for reduced motion', () => {
  const css = readCss('index.css');
  // Comments explain the reduced-motion split but are not rules.
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(rules, /@keyframes shellPulse/, 'the pulse itself stays app-owned');
  assert.doesNotMatch(rules, /prefers-reduced-motion/, 'base.css is the single motion opt-out');
});

test('modal is capped to the viewport and scrolls instead of clipping its actions', () => {
  const css = readCss('modal.css');
  assert.match(css, /\.modal\s*\{[^}]*max-height:\s*calc\(100dvh - 32px\)/s);
  assert.match(css, /\.modal\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(css, /\.modal-overlay\s*\{[^}]*padding:\s*16px/s);
});

test('the icon-size range keeps a focus ring (no bare outline: none)', () => {
  const css = readCss('modal.css');
  assert.doesNotMatch(css, /outline:\s*(none|0)\b/);
});

test('sync profile radios stay in the tab order and keep a visible focus ring', () => {
  const css = readCss('settings.css');
  const radioRule = css.match(/\.segment-option input\[type='radio'\]\s*\{([^}]*)\}/s)?.[1] || '';

  assert.doesNotMatch(
    radioRule,
    /display:\s*none/,
    'display:none removes the radios from the tab order'
  );
  assert.match(
    radioRule,
    /clip-path:\s*inset\(50%\)/,
    'the radios are visually hidden, not removed'
  );
  assert.match(
    css,
    /\.segment-option input\[type='radio'\]:focus-visible \+ span\s*\{[^}]*outline:\s*2px solid var\(--accent\)/s,
    'the clipped radio moves its focus ring to the visible label'
  );
});

test('the pinned grid ships empty so #quick-actions is never cleared with it', () => {
  assert.match(readHtml('newtab/index.html'), /<div class="links-grid" id="pinned-grid"><\/div>/);
});
