const path = require('path');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_ZIP_DIR = path.join(ROOT_DIR, 'dist-zip');
const ZIP_FILE = path.join(DIST_ZIP_DIR, 'gesture.zip');

console.log('Building content scripts...');
execSync('node scripts/build.js', { stdio: 'inherit', cwd: ROOT_DIR });

const includes = ['manifest.json', 'background', 'content', 'dist', 'icons', 'shared', 'ui', 'offscreen', 'types'];

(async () => {
  try {
    const { packZip } = await import('../../../../shared/scripts/pack-zip.mjs');
    const result = await packZip({
      rootDir: ROOT_DIR,
      zipPath: ZIP_FILE,
      includes,
      excludes: ['.DS_Store', 'Thumbs.db']
    });
    console.log(`\x1b[32m✔ Created extension zip package at ${ZIP_FILE} (${result.entryCount} entries, ${(result.byteSize / 1024).toFixed(1)} KB)\x1b[0m`);
  } catch (error) {
    console.error('\x1b[31m✘ Packaging zip failed:\x1b[0m', error.message);
    process.exit(1);
  }
})();
