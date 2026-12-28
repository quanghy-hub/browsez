import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packZip } from '../../../../shared/scripts/pack-zip.mjs';
import { copyKitsForApp, copySharedDirsForApp } from '../../../../shared/scripts/kit-copy.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REEL_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(REEL_ROOT, 'dist');
const ZIP_PATH = path.join(DIST_DIR, 'reel.zip');

// Same staging exclusions as shared/scripts/build-platform.mjs.
const EXCLUDED = new Set([
  'node_modules', 'dist', 'dist-zip', 'dist-mobile',
  'web-ext-artifacts', 'tests', '.github', '.husky', '.vscode',
]);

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

  // Source tree has no materialized kits (shared/toast-kit, popup/<kit>/,
  // popup/media-detector live once in shared/; build-platform.mjs copies
  // them into dist/). Stage a copy and materialize kits there — exactly
  // like build-platform — instead of failing on the missing include or
  // polluting the source tree; works from source and from dist/ too.
  const staging = await mkdtemp(path.join(os.tmpdir(), 'browsez-reel-zip-'));
  try {
    fs.cpSync(REEL_ROOT, staging, {
      recursive: true,
      dereference: true,
      // Dereferencing makes cpSync follow symlinks; one broken symlink
      // anywhere in the tree must not abort the whole zip build, so skip
      // entries that cannot be stat'ed (broken symlink / vanished file).
      filter: (srcPath) => {
        if (EXCLUDED.has(path.basename(srcPath))) return false;
        try {
          fs.statSync(srcPath);
        } catch {
          return false;
        }
        return true;
      },
    });
    copyKitsForApp('reel', staging);
    copySharedDirsForApp('reel', staging);

    const result = await packZip({
      rootDir: staging,
      zipPath: ZIP_PATH,
      includes,
      excludes: new Set(['.DS_Store', 'Thumbs.db', 'cookies.txt', '__pycache__', '.pyc', '.py', '.sh', '.md', 'tests', 'node_modules'])
    });

    console.log(`\x1b[32m✔ Successfully created reel.zip package at ${ZIP_PATH} (${result.entryCount} entries, ${(result.byteSize / 1024).toFixed(1)} KB)\x1b[0m`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\x1b[31m✘ Failed to package Reel extension:\x1b[0m', err.message);
  process.exit(1);
});
