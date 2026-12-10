/**
 * Copies the shared kits (shared/<kit>/) and the other shared directories
 * (shared/<dir>/: browser-compat, media-detector, offscreen-runtime, sync-core)
 * into a built app.
 *
 * They exist once, in shared/. Each app consumes them from the path it has always
 * used (gesture: shared/<name>/, homepage/session/pacs: src/shared/<name>/, reel:
 * popup/<kit>/ and popup/media-detector/, plus shared/toast-kit/), so
 * build-platform.mjs copies them into dist/<platform>/<app>/ before the app's own
 * bundler runs. The mappings live in platform-apps.mjs (KIT_TARGETS,
 * SHARED_DIR_TARGETS) so a new app never needs an if-chain.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KIT_NAMES, KIT_TARGETS, SHARED_DIR_NAMES, SHARED_DIR_TARGETS } from './platform-apps.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Validates one app's entry of a shared-source map.
 *
 * @param {string} mapName Name of the map, for error messages.
 * @param {Record<string, Record<string, string>>} map The map itself.
 * @param {string[]} allowedNames Source directory names that may be copied.
 * @param {string} app
 * @returns {Record<string, string>} source name -> app-relative target directory
 */
function targetsForApp(mapName, map, allowedNames, app) {
  const targets = map[app];
  if (!targets) {
    throw new Error(`platform-apps.mjs: ${mapName} has no entry for app "${app}"`);
  }
  for (const [name, relTarget] of Object.entries(targets)) {
    if (!allowedNames.includes(name)) {
      throw new Error(`platform-apps.mjs: ${mapName}.${app} lists unknown shared dir "${name}"`);
    }
    if (typeof relTarget !== 'string' || !relTarget || path.isAbsolute(relTarget)) {
      throw new Error(`platform-apps.mjs: ${mapName}.${app}.${name} must be an app-relative path`);
    }
  }
  return targets;
}

/**
 * Resolves the kits one app needs.
 *
 * @param {string} app
 * @returns {Record<string, string>} kit name -> app-relative target directory
 */
export function kitsForApp(app) {
  return targetsForApp('KIT_TARGETS', KIT_TARGETS, KIT_NAMES, app);
}

/**
 * Resolves the non-kit shared directories one app needs.
 *
 * @param {string} app
 * @returns {Record<string, string>} shared dir name -> app-relative target directory
 */
export function sharedDirsForApp(app) {
  return targetsForApp('SHARED_DIR_TARGETS', SHARED_DIR_TARGETS, SHARED_DIR_NAMES, app);
}

/**
 * Copies shared/<name>/ directories into outDir at the app's paths. Targets are
 * cleared first, so a stale build (or a re-added vendored copy) cannot shadow the
 * canonical directory.
 *
 * @param {Record<string, string>} targets source name -> app-relative target directory
 * @param {string} outDir Directory of the built app (e.g. dist/chromez/gesture).
 * @param {string} repoRoot
 * @param {string} kind Label used in error messages ("kit" or "shared dir").
 * @returns {Array<{ name: string, target: string, dest: string }>} What was copied.
 */
function copySharedTargets(targets, outDir, repoRoot, kind) {
  const copied = [];
  for (const [name, relTarget] of Object.entries(targets)) {
    const source = path.join(repoRoot, 'shared', name);
    if (!fs.existsSync(source)) {
      throw new Error(`missing canonical ${kind} ${path.relative(repoRoot, source) || source}`);
    }
    const dest = path.join(outDir, relTarget);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // Docs (*.md, e.g. ui-kit README.md) must not ship in dist; they are not
    // needed at runtime and bloat every platform build.
    fs.cpSync(source, dest, {
      recursive: true,
      dereference: true,
      filter: (srcPath) => path.extname(srcPath).toLowerCase() !== '.md',
    });
    copied.push({ name, target: relTarget, dest });
  }
  return copied;
}

/**
 * Copies every kit the app uses from shared/<kit>/ into outDir at the app's path.
 *
 * @param {string} app App name from APP_PLATFORMS.
 * @param {string} outDir Directory of the built app (e.g. dist/chromez/gesture).
 * @param {{ repoRoot?: string }} [options]
 * @returns {Array<{ kit: string, target: string, dest: string }>} What was copied.
 */
export function copyKitsForApp(app, outDir, options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  return copySharedTargets(kitsForApp(app), outDir, repoRoot, 'kit').map(({ name, target, dest }) => ({
    kit: name,
    target,
    dest,
  }));
}

/**
 * Copies every non-kit shared directory the app uses (browser-compat,
 * media-detector, offscreen-runtime, sync-core) from shared/<dir>/ into outDir at
 * the app's path.
 *
 * @param {string} app App name from APP_PLATFORMS.
 * @param {string} outDir Directory of the built app (e.g. dist/firefoxz/pacs).
 * @param {{ repoRoot?: string }} [options]
 * @returns {Array<{ sharedDir: string, target: string, dest: string }>} What was copied.
 */
export function copySharedDirsForApp(app, outDir, options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  return copySharedTargets(sharedDirsForApp(app), outDir, repoRoot, 'shared dir').map(({ name, target, dest }) => ({
    sharedDir: name,
    target,
    dest,
  }));
}
