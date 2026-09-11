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
    scriptPath: path.join(rootDir, 'host', 'yt_dlp_host.py')
  }
});
