// Builds dist/session-switcher.zip with zero dependencies.
// Usage: node scripts/zip.mjs [output-path]
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packZip } from '../../../../shared/scripts/pack-zip.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUTPUT = join(ROOT, 'dist', 'session-switcher.zip');
const output = process.argv[2] || DEFAULT_OUTPUT;

const result = await packZip({
  rootDir: ROOT,
  zipPath: output,
  includes: ['manifest.json', 'src', 'assets'],
  excludes: new Set(['.git', 'node_modules', '.zip', '.md'])
});

console.log(
  `✓ session-switcher.zip (${result.entryCount} files, ${(
    result.byteSize / 1024
  ).toFixed(1)} KB) → ${output}`
);
