/**
 * Universal Firefox Extension Installer for macOS
 * Builds .xpi via web-ext and installs directly into Firefox profiles.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

/**
 * Resolves available Firefox profile directories on macOS.
 *
 * @param {string} [filterKeyword='dev-edition'] 'all' or substring filter like 'dev-edition'
 * @returns {Array<{ name: string, path: string, extensionsDir: string }>}
 */
export function getFirefoxProfiles(filterKeyword = 'dev-edition') {
  const profilesDir = path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Firefox',
    'Profiles'
  );

  if (!fs.existsSync(profilesDir)) {
    return [];
  }

  const entries = fs.readdirSync(profilesDir).filter((dir) => !dir.startsWith('.'));
  const matching = filterKeyword === 'all'
    ? entries
    : entries.filter((dir) => dir.includes(filterKeyword));

  return matching.map((profileName) => {
    const profilePath = path.join(profilesDir, profileName);
    return {
      name: profileName,
      path: profilePath,
      extensionsDir: path.join(profilePath, 'extensions')
    };
  });
}

/**
 * Registers a Native Messaging Host for Mozilla Firefox on macOS.
 *
 * @param {object} options
 * @param {string} options.name e.g. 'com.best.ytdlp'
 * @param {string} options.description
 * @param {string} options.scriptPath absolute path to executable
 * @param {string} options.extensionId
 */
export function registerMozillaNativeHost({ name, description, scriptPath, extensionId }) {
  if (!name || !scriptPath || !extensionId) {
    throw new Error('registerMozillaNativeHost requires name, scriptPath, and extensionId');
  }

  try {
    fs.chmodSync(scriptPath, 0o755);
  } catch (error) {
    console.warn(`⚠ Cảnh báo khi phân quyền script (${scriptPath}): ${error.message}`);
  }

  const mozillaHostsDir = path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Mozilla',
    'NativeMessagingHosts'
  );

  if (!fs.existsSync(mozillaHostsDir)) {
    fs.mkdirSync(mozillaHostsDir, { recursive: true });
  }

  const hostManifest = {
    name,
    description: description || `${name} host for Firefox`,
    path: scriptPath,
    type: 'stdio',
    allowed_extensions: [extensionId]
  };

  const targetFile = path.join(mozillaHostsDir, `${name}.json`);
  fs.writeFileSync(targetFile, JSON.stringify(hostManifest, null, 2) + '\n', 'utf8');
  console.log(`\x1b[32m✔ Đã đăng ký Native Messaging Host: ${targetFile}\x1b[0m`);
}

/**
 * Builds .xpi and installs the extension into matching Firefox profiles.
 *
 * @param {object} options
 * @param {string} [options.rootDir=process.cwd()]
 * @param {string} [options.preBuild] Optional command to run before web-ext build (e.g. 'node scripts/build.js')
 * @param {string} [options.profileFilter='dev-edition']
 * @param {object} [options.nativeHost]
 * @returns {{ extensionId: string, xpiFile: string, installedCount: number }}
 */
export function buildAndInstallExtension(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const manifestPath = path.join(rootDir, 'manifest.json');

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Không tìm thấy manifest.json tại: ${rootDir}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const extensionId = manifest.browser_specific_settings?.gecko?.id;

  if (!extensionId) {
    throw new Error(`Không tìm thấy gecko.id trong ${manifestPath}`);
  }

  const appName = manifest.name || path.basename(rootDir);
  console.log(`\n\x1b[36m🚀 === [${appName}] v${manifest.version} ===\x1b[0m`);

  // 1. Run pre-build command if specified
  if (options.preBuild) {
    console.log(`🔨 Đang chạy pre-build: ${options.preBuild}`);
    execSync(options.preBuild, { stdio: 'inherit', cwd: rootDir });
  }

  // 2. Build .xpi using web-ext
  console.log('📦 Đang đóng gói .xpi qua web-ext...');
  execSync('npm run build:firefox', { stdio: 'inherit', cwd: rootDir });

  // 3. Find produced .xpi artifact
  const artifactsDir = path.join(rootDir, 'web-ext-artifacts');
  if (!fs.existsSync(artifactsDir)) {
    throw new Error(`Không tìm thấy thư mục web-ext-artifacts tại: ${artifactsDir}`);
  }

  const xpiFiles = fs.readdirSync(artifactsDir).filter((f) => f.endsWith('.xpi'));
  const targetName = xpiFiles.find((f) => f.includes(manifest.version)) || xpiFiles[0];
  if (!targetName) {
    throw new Error(`Không tìm thấy file .xpi trong ${artifactsDir}`);
  }

  const xpiFile = path.join(artifactsDir, targetName);

  // 4. Install into Firefox profiles
  const profiles = getFirefoxProfiles(options.profileFilter || 'dev-edition');
  let installedCount = 0;

  if (profiles.length === 0) {
    console.warn(`⚠ Không tìm thấy profile Firefox nào phù hợp với bộ lọc '${options.profileFilter || 'dev-edition'}'.`);
  } else {
    for (const profile of profiles) {
      if (!fs.existsSync(profile.extensionsDir)) {
        fs.mkdirSync(profile.extensionsDir, { recursive: true });
      }
      const targetXpi = path.join(profile.extensionsDir, `${extensionId}.xpi`);
      fs.copyFileSync(xpiFile, targetXpi);
      console.log(`\x1b[32m✔ Đã cài đặt vào Profile (${profile.name}):\n  -> ${targetXpi}\x1b[0m`);
      installedCount++;
    }
  }

  // 5. Optional Native Messaging Host registration
  if (options.nativeHost) {
    registerMozillaNativeHost({
      ...options.nativeHost,
      extensionId
    });
  }

  console.log(`\x1b[32m🎉 Hoàn tất cài đặt [${appName}] vào ${installedCount} profile Firefox!\x1b[0m`);

  return { extensionId, xpiFile, installedCount };
}
