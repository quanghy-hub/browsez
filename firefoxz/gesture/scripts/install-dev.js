const path = require('node:path');

(async () => {
    const { buildAndInstallExtension } = await import('../../../shared/firefox-dev/installer.mjs');
    const rootDir = path.resolve(__dirname, '..');
    buildAndInstallExtension({
        rootDir,
        preBuild: 'node scripts/build.js'
    });
})();
