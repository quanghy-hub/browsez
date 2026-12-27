import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packZip } from '../../../../shared/scripts/pack-zip.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = path.join(ROOT_DIR, 'web-ext-artifacts');

// Explicit allow-list: only files the extension needs ever reach the .xpi.
// (A deny-list once let the native host's cookies.txt ship inside the package.)
export const XPI_INCLUDES = [
  'manifest.json',
  'background',
  'content',
  'downloads',
  'downloads.html',
  'downloads.css',
  'popup',
  'popup.html',
  'popup.css',
  'shared/toast-kit',
  'icon16.png',
  'icon48.png',
  'icon128.png'
];

export const XPI_EXCLUDES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'cookies.txt',
  '__pycache__',
  '.pyc',
  '.py',
  '.sh',
  '.md',
  'tests',
  'node_modules'
]);

async function main() {
  const manifest = JSON.parse(await readFile(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
  const name = String(manifest.name || 'reel').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const xpiPath = path.join(ARTIFACTS_DIR, `${name}-${manifest.version}.xpi`);

  await mkdir(ARTIFACTS_DIR, { recursive: true });
  await rm(xpiPath, { force: true });

  const result = await packZip({
    rootDir: ROOT_DIR,
    zipPath: xpiPath,
    includes: XPI_INCLUDES,
    excludes: XPI_EXCLUDES
  });

  console.log(`✔ Built ${path.relative(ROOT_DIR, xpiPath)} (${result.entryCount} entries, ${(result.byteSize / 1024).toFixed(1)} KB)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('✘ Failed to build Reel .xpi:', error.message);
    process.exit(1);
  });
}
