import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packZip } from '../../../../shared/scripts/pack-zip.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REEL_ROOT = path.resolve(__dirname, '..');
const EXTENSION_DIR = REEL_ROOT;
const DIST_DIR = path.join(REEL_ROOT, 'dist');
const ZIP_PATH = path.join(DIST_DIR, 'reel.zip');

const includes = [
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

async function main() {
  await mkdir(DIST_DIR, { recursive: true });

  const result = await packZip({
    rootDir: EXTENSION_DIR,
    zipPath: ZIP_PATH,
    includes,
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'cookies.txt', '__pycache__', '.pyc', '.py', '.sh', '.md', 'tests', 'node_modules'])
  });

  console.log(`\x1b[32m✔ Successfully created reel.zip package at ${ZIP_PATH} (${result.entryCount} entries, ${(result.byteSize / 1024).toFixed(1)} KB)\x1b[0m`);
}

main().catch((err) => {
  console.error('\x1b[31m✘ Failed to package Reel extension:\x1b[0m', err.message);
  process.exit(1);
});
