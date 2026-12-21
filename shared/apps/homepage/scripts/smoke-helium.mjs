#!/usr/bin/env node
/**
 * Isolated headless Helium smoke test for dist/chromez/homepage.
 * Uses temporary directories and never touches the user's browser profile.
 * Verifies real _favicon/ MIME sniffing (Helium returns blob.type === "")
 * and confirms chrome://newtab loads without console/CORS/uncaught errors.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELIUM_BIN = process.env.HELIUM_BIN || '/Applications/Helium.app/Contents/MacOS/Helium';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const DIST_DIR = path.join(REPO_ROOT, 'dist', 'chromez', 'homepage');

if (!fs.existsSync(HELIUM_BIN)) {
  console.log(`[smoke-helium] skipped: binary not found at ${HELIUM_BIN}`);
  process.exit(0);
}
if (!fs.existsSync(path.join(DIST_DIR, 'manifest.json'))) {
  console.error(`[smoke-helium] missing built extension at ${DIST_DIR} (run npm run build:all)`);
  process.exit(1);
}

const tmpExt = fs.mkdtempSync(path.join(os.tmpdir(), 'homepage-smoke-ext-'));
const tmpProf = fs.mkdtempSync(path.join(os.tmpdir(), 'homepage-smoke-prof-'));

try {
  // 1. Real _favicon/ + host_permissions fetch verification via copied extension.
  fs.cpSync(DIST_DIR, tmpExt, { recursive: true });
  fs.writeFileSync(
    path.join(tmpExt, 'src', 'newtab', 'verify.html'),
    '<!doctype html><script type="module" src="verify.js"></script>\n'
  );
  fs.writeFileSync(
    path.join(tmpExt, 'src', 'newtab', 'verify.js'),
    `import { fetchFaviconDataUrl } from './favicon-fetch.js';
const extId = chrome.runtime.id;
const probeUrl = \`chrome-extension://\${extId}/_favicon/?pageUrl=\${encodeURIComponent('http://favicon-probe.invalid/')}&size=1024\`;
const checks = [
  ['probe', probeUrl, 2000],
  ['drive', 'https://www.google.com/s2/favicons?domain=drive.google.com&sz=128', 4000],
  ['keep', 'https://ssl.gstatic.com/keep/icon_2020q4v2_128.png', 4000]
];
for (const [label, url, timeoutMs] of checks) {
  try {
    const res = await fetchFaviconDataUrl([url], { timeoutMs });
    const ok = res.dataUrl?.startsWith('data:image/');
    console.log(\`SMOKE \${label} \${ok ? 'OK' : 'BAD'} len=\${res.dataUrl?.length || 0}\`);
  } catch (err) {
    console.log(\`SMOKE \${label} ERR \${err?.message || err}\`);
  }
}
console.log('SMOKE_DONE');
`
  );
  const manifestPath = path.join(tmpExt, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.chrome_url_overrides = { newtab: 'src/newtab/verify.html' };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const run1 = spawnSync(
    HELIUM_BIN,
    [
      '--headless=new',
      '--no-first-run',
      '--disable-sync',
      `--user-data-dir=${tmpProf}`,
      `--load-extension=${tmpExt}`,
      '--enable-logging=stderr',
      '--v=0',
      '--virtual-time-budget=8000',
      'chrome://newtab'
    ],
    { encoding: 'utf8', timeout: 20000 }
  );
  const out1 = `${run1.stdout || ''}\n${run1.stderr || ''}`;
  const smokeLines = out1.split('\n').filter((line) => line.includes('SMOKE'));
  for (const line of smokeLines) console.log(line);
  if (
    !out1.includes('SMOKE probe OK') ||
    !out1.includes('SMOKE drive OK') ||
    !out1.includes('SMOKE keep OK')
  ) {
    console.error('[smoke-helium] FAILED favicon fetch check');
    process.exit(1);
  }

  // 2. Real dist/chromez/homepage newtab load check (zero CORS/console errors).
  const tmpProf2 = fs.mkdtempSync(path.join(os.tmpdir(), 'homepage-smoke-prof2-'));
  try {
    const run2 = spawnSync(
      HELIUM_BIN,
      [
        '--headless=new',
        '--no-first-run',
        '--disable-sync',
        `--user-data-dir=${tmpProf2}`,
        `--load-extension=${DIST_DIR}`,
        '--enable-logging=stderr',
        '--v=0',
        '--virtual-time-budget=8000',
        'chrome://newtab'
      ],
      { encoding: 'utf8', timeout: 20000 }
    );
    const out2 = `${run2.stdout || ''}\n${run2.stderr || ''}`;
    const errors = out2
      .split('\n')
      .filter((line) => /CONSOLE|CORS|Uncaught|error:chrome/i.test(line));
    if (errors.length) {
      console.error('[smoke-helium] unexpected newtab errors:\n' + errors.join('\n'));
      process.exit(1);
    }
  } finally {
    fs.rmSync(tmpProf2, { recursive: true, force: true });
  }

  console.log('[smoke-helium] PASS');
} finally {
  fs.rmSync(tmpExt, { recursive: true, force: true });
  fs.rmSync(tmpProf, { recursive: true, force: true });
}
