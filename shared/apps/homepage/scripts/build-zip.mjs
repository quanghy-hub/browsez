/**
 * Cross-platform packaging script for Homepage.
 * Delegates to the unified pure-Node zero-dependency ZIP packager in @browsez/shared.
 */
import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, collectFiles, writeZip, packZip } from '../../../../shared/scripts/pack-zip.mjs';

export { crc32, collectFiles, writeZip, packZip };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ZIP_PATH = path.join(ROOT, 'homepage.zip');
const ITEMS = ['src', 'assets', 'manifest.json', 'README.md'];
// Never ship personal git-ignored config (*.local.js) or test-only shared kits.
const EXCLUDED_NAMES = new Set(['test-kit', 'tests', 'node_modules', '.DS_Store']);

export function isPackagedPath(filePath) {
  const name = path.basename(filePath);
  return (
    !EXCLUDED_NAMES.has(name) && !/\.local\.[cm]?js$/.test(name) && !/\.test\.[cm]?js$/.test(name)
  );
}

async function main() {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  for (const item of ITEMS) {
    const source = path.join(ROOT, item);
    if (!existsSync(source)) {
      console.error(`Missing required item: ${source}`);
      process.exit(1);
    }
    await cp(source, path.join(DIST, item), {
      recursive: true,
      dereference: true,
      filter: isPackagedPath
    });
  }

  if (existsSync(ZIP_PATH)) {
    await rm(ZIP_PATH, { force: true });
  }

  const files = await collectFiles(DIST);
  await writeZip(ZIP_PATH, files);
  console.log(`Built: ${ZIP_PATH} (${files.length} entries)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
