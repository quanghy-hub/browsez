/**
 * Guards the shared UI foundation kit (shared/ui-kit/).
 *
 * Wave 1 ships the kit only: CSS, no JS, no app wiring of stylesheets. This test
 * pins what later waves and the apps can rely on:
 *   - the layer files exist and tokens.css defines every required semantic group;
 *   - base.css keeps the focus ring, the reduced-motion opt-out and the tap floor;
 *   - no ui-kit file removes an outline without shipping a :focus-visible rule;
 *   - the kit stays flat (no gradient, no blur) and does not grow a JS runtime;
 *   - every app target receives the kit through KIT_TARGETS;
 *   - the dead shared/platform-mac/tokens.css has no consumer and no longer ships.
 *
 * Dependency-free: node:test + node:fs, no network, no app build.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS, KIT_NAMES, KIT_TARGETS } from '../scripts/platform-apps.mjs';
import { copyKitsForApp } from '../scripts/kit-copy.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KIT_DIR = path.join(REPO_ROOT, 'shared', 'ui-kit');

/** The layer files, in load order. */
const LAYERS = [
  'tokens.css',
  'base.css',
  'button.css',
  'field.css',
  'surface.css',
  'dialog.css',
  'feedback.css',
];

/** Required semantic tokens per group (see README: tokens -> base -> primitives). */
const REQUIRED_TOKENS = {
  color: [
    '--surface',
    '--surface-raised',
    '--surface-hover',
    '--border',
    '--border-strong',
    '--text',
    '--text-muted',
    '--text-faint',
    '--accent',
    '--accent-strong',
    '--success',
    '--warning',
    '--danger',
  ],
  spacing: ['--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6', '--space-7'],
  radius: ['--radius-sm', '--radius-md', '--radius-lg', '--radius-full'],
  typography: ['--font-ui', '--font-mono', '--text-xs', '--text-sm', '--text-md', '--text-lg'],
  motion: ['--ease', '--duration-fast', '--duration-base'],
};

/** Real de-facto values measured in the apps that ship today. */
const EXPECTED_VALUES = {
  '--space-1': '4px',
  '--space-2': '6px',
  '--space-3': '8px',
  '--space-4': '10px',
  '--space-5': '12px',
  '--space-6': '16px',
  '--space-7': '24px',
  '--radius-sm': '6px',
  '--radius-md': '10px',
  '--radius-lg': '14px',
  '--radius-full': '999px',
  '--text-xs': '10px',
  '--text-sm': '11px',
  '--text-md': '12px',
  '--text-lg': '13px',
};

function readKit(file) {
  return fs.readFileSync(path.join(KIT_DIR, file), 'utf8');
}

/** ui-kit files by extension; the kit must never contain anything but CSS/markdown. */
function kitFiles() {
  return fs.readdirSync(KIT_DIR).sort();
}

/** Every file the kit ships (no subdirectories are allowed either). */
function kitTree() {
  const found = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel);
      else found.push(rel);
    }
  };
  walk(KIT_DIR, '');
  return found.sort();
}

/** Relative file list of a directory, for comparing a build copy against its source. */
function listFiles(dir) {
  const files = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel);
      else files.push(rel);
    }
  };
  walk(dir, '');
  return files.sort();
}

/** Repo text files worth grepping for a dead reference, excluding build output. */
function repoTextFiles(dir = REPO_ROOT, prefix = '') {
  const SKIP = new Set(['node_modules', 'dist', 'dist-mobile', 'dist-zip', '.git', 'web-ext-artifacts']);
  const EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.json', '.md', '.ts']);
  const found = [];
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) continue;
      found.push(...repoTextFiles(dir, rel));
    } else if (EXT.has(path.extname(entry.name))) {
      found.push(rel);
    }
  }
  return found;
}

test('the kit ships exactly the documented layers plus its README', () => {
  const files = kitTree();
  for (const layer of LAYERS) {
    assert.ok(files.includes(layer), `shared/ui-kit/${layer} is missing`);
  }
  assert.ok(files.includes('README.md'), 'shared/ui-kit/README.md is missing');
  const unexpected = files.filter((file) => !LAYERS.includes(file) && file !== 'README.md');
  assert.deepEqual(unexpected, [], `unexpected files in shared/ui-kit: ${unexpected.join(', ')}`);
});

test('the kit is CSS only: no JS, no package.json, no build step', () => {
  const offenders = kitTree().filter((file) => !file.endsWith('.css') && !file.endsWith('.md'));
  assert.deepEqual(offenders, [], `the ui-kit must stay CSS/markdown only, found: ${offenders.join(', ')}`);
  for (const file of kitTree().filter((name) => name.endsWith('.css'))) {
    assert.doesNotMatch(readKit(file), /@import/, `${file} must not @import another layer (load order is the app's job)`);
  }
});

test('tokens.css defines every required semantic group', () => {
  const css = readKit('tokens.css');
  for (const [group, tokens] of Object.entries(REQUIRED_TOKENS)) {
    for (const token of tokens) {
      assert.match(css, new RegExp(`${token}\\s*:`), `tokens.css: ${group} token ${token} is not defined`);
    }
  }
  // Dark default, light override, and the browser told about both.
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*light dark/s, 'tokens.css must set color-scheme: light dark');
  assert.match(css, /@media\s*\(prefers-color-scheme:\s*light\)/, 'tokens.css must override for the light scheme');
});

test('tokens.css keeps the real de-facto scale (spacing/radius/type)', () => {
  const css = readKit('tokens.css');
  for (const [token, value] of Object.entries(EXPECTED_VALUES)) {
    assert.match(
      css,
      new RegExp(`${token}\\s*:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*;`),
      `tokens.css: ${token} must stay ${value}`
    );
  }
});

test('tokens.css exposes a per-app override hook for every colour', () => {
  const css = readKit('tokens.css');
  for (const token of REQUIRED_TOKENS.color) {
    const hook = `--app-${token.slice(2)}`;
    assert.match(
      css,
      new RegExp(`${token}\\s*:\\s*var\\(${hook},`),
      `tokens.css: ${token} must read ${hook} so an app can re-point it without forking`
    );
  }
});

test('base.css keeps the shared focus ring, placeholder and reduced-motion opt-out', () => {
  const css = readKit('base.css');
  assert.match(css, /box-sizing:\s*border-box/, 'base.css must reset box-sizing');
  assert.match(css, /\*\s*\{[^}]*margin:\s*0/s, 'base.css must reset margin');
  assert.match(
    css,
    /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)[^}]*outline-offset:\s*2px/s,
    'base.css must ship the 2px --accent focus ring with a 2px offset'
  );
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, 'base.css must honour prefers-reduced-motion');
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)[^@]*animation-duration/s,
    'prefers-reduced-motion must kill animation-duration'
  );
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)[^@]*transition-duration/s,
    'prefers-reduced-motion must kill transition-duration'
  );
  assert.match(css, /::placeholder\s*\{[^}]*color:\s*var\(--text-faint\)/s, 'base.css must style ::placeholder');
  assert.match(css, /color-scheme:\s*light dark/, 'base.css must declare color-scheme');
  assert.match(css, /\[data-tap\]\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s, 'base.css must ship the 44px tap floor');
});

test('no ui-kit file removes an outline without shipping a :focus-visible rule', () => {
  for (const file of kitTree().filter((name) => name.endsWith('.css'))) {
    const css = readKit(file);
    const killsOutline = /outline:\s*(0|none)\b/.test(css);
    if (!killsOutline) continue;
    assert.match(
      css,
      /:focus-visible/,
      `${file} sets outline: 0/none but has no :focus-visible rule to replace the ring`
    );
    // The removal may only target the non-keyboard focus state.
    assert.match(
      css,
      /:focus:not\(:focus-visible\)/,
      `${file} must only remove the outline for :focus:not(:focus-visible)`
    );
  }
});

test('primitives stay native and flat: no widget JS, no gradient, no blur', () => {
  for (const file of kitTree().filter((name) => name.endsWith('.css'))) {
    const css = readKit(file);
    assert.doesNotMatch(css, /(linear|radial|conic)-gradient\(/, `${file} must stay flat (no gradient)`);
    assert.doesNotMatch(css, /backdrop-filter/, `${file} must not use backdrop-filter (no glassmorphism)`);
    // Native select keeps its arrow; removing appearance from the select widget is the regression.
    assert.doesNotMatch(css, /appearance:\s*none/, `${file} must not hide a native control with appearance: none`);
  }
  // Every primitive is backed by an element selector.
  const button = readKit('button.css');
  assert.match(button, /^button\s*\{/m, 'button.css must style the native <button>');
  for (const variant of ['primary', 'secondary', 'danger', 'icon']) {
    assert.match(button, new RegExp(`button\\[data-variant='${variant}'\\]`), `button.css is missing [data-variant=${variant}]`);
  }
  assert.match(button, /button:disabled/, 'button.css must style the disabled state');

  const field = readKit('field.css');
  assert.match(field, /select\s*\{[^}]*appearance:\s*auto/s, 'field.css must keep the native select arrow');
  assert.match(field, /accent-color:\s*var\(--accent\)/, 'field.css must tint checkbox/radio/range with accent-color');

  const dialog = readKit('dialog.css');
  assert.match(dialog, /^dialog\s*\{/m, 'dialog.css must style the native <dialog>');
  assert.match(dialog, /dialog::backdrop\s*\{/, 'dialog.css must style ::backdrop');
  for (const size of ['popup', 'sheet', 'modal']) {
    assert.match(dialog, new RegExp(`dialog\\[data-size='${size}'\\]`), `dialog.css is missing [data-size=${size}]`);
  }
  assert.match(dialog, /max-height:[^;]*dvh/, 'dialog.css must cap its height in dvh');

  const feedback = readKit('feedback.css');
  assert.match(feedback, /\[role='status'\]/, "feedback.css must style [role='status']");
  assert.match(feedback, /\[data-badge\]/, 'feedback.css must style the badge');
  assert.match(feedback, /fieldset\[data-segmented\]/, 'feedback.css must build the segmented control from <fieldset>');
  assert.match(
    feedback,
    /fieldset\[data-segmented\][^{]*input\[type='radio'\]/,
    'the segmented control must stay backed by native radios'
  );
});

test('README documents the layer map, the native-first rule and the class mapping', () => {
  const readme = fs.readFileSync(path.join(KIT_DIR, 'README.md'), 'utf8');
  for (const layer of LAYERS) {
    assert.ok(readme.includes(layer), `README.md must document ${layer}`);
  }
  for (const heading of ['Layer map', 'Native-first rule', 'How an app includes the kit', 'Mapping from today']) {
    assert.match(readme, new RegExp(heading), `README.md must keep the "${heading}" section`);
  }
});

test('every app target receives the ui-kit', () => {
  assert.ok(KIT_NAMES.includes('ui-kit'), "platform-apps.mjs: KIT_NAMES must list 'ui-kit'");
  for (const app of Object.keys(APP_PLATFORMS)) {
    const target = KIT_TARGETS[app]?.['ui-kit'];
    assert.equal(typeof target, 'string', `platform-apps.mjs: KIT_TARGETS.${app} must receive 'ui-kit'`);
    assert.ok(target && !path.isAbsolute(target), `KIT_TARGETS.${app}['ui-kit'] must be an app-relative path`);
  }
});

test('copyKitsForApp hands every app a byte-identical ui-kit', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browsez-ui-kit-'));
  try {
    for (const app of Object.keys(APP_PLATFORMS)) {
      const outDir = path.join(tmp, 'dist', 'chromez', app);
      fs.mkdirSync(outDir, { recursive: true });

      const copied = copyKitsForApp(app, outDir);
      const entry = copied.find((item) => item.kit === 'ui-kit');
      assert.ok(entry, `copyKitsForApp('${app}') did not copy the ui-kit`);
      assert.equal(entry.target, KIT_TARGETS[app]['ui-kit']);

      const dest = path.join(outDir, entry.target);
      // The shipped copy excludes *.md docs by design (see kit-copy.mjs).
      assert.deepEqual(listFiles(dest), listFiles(KIT_DIR).filter((f) => !f.endsWith('.md')), `${app}/${entry.target} file list differs from shared/ui-kit`);
      for (const file of listFiles(dest)) {
        assert.equal(
          fs.readFileSync(path.join(dest, file), 'utf8'),
          fs.readFileSync(path.join(KIT_DIR, file), 'utf8'),
          `${app}/${entry.target}/${file} differs from shared/ui-kit/${file}`
        );
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the dead platform-mac token file is gone and nothing references it', () => {
  assert.ok(
    !fs.existsSync(path.join(REPO_ROOT, 'shared', 'platform-mac', 'tokens.css')),
    'shared/platform-mac/tokens.css must be deleted: shared/ui-kit/tokens.css is the only token source'
  );
  assert.ok(
    fs.existsSync(path.join(KIT_DIR, 'tokens.css')),
    'shared/ui-kit/tokens.css must exist'
  );

  const offenders = repoTextFiles().filter((file) => {
    // The kit is the replacement, and this test names the dead file on purpose.
    if (file.startsWith('shared/ui-kit/') || file === 'shared/tests/ui-kit.test.mjs') return false;
    const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
    return /platform-mac\/tokens|--mac-(surface|border|text|radius|accent|shadow|blur|font)/.test(text);
  });
  assert.deepEqual(offenders, [], `files still reference the deleted platform-mac tokens: ${offenders.join(', ')}`);
});
