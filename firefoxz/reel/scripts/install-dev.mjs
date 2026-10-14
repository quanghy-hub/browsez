import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAndInstallExtension } from '../../../shared/firefox-dev/installer.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
buildAndInstallExtension({
  rootDir,
  profileFilter: 'all',
  nativeHost: {
    name: 'com.best.ytdlp',
    description: 'Reel Native Messaging Host for Firefox',
    // Physical path, so this and install.sh register the same host.
    scriptPath: fs.realpathSync(path.join(rootDir, 'host', 'yt_dlp_host.py'))
  }
});
