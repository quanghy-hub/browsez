#!/usr/bin/env node
/**
 * Manifest sanity check for every extension in the monorepo (read-only).
 *
 * - Every file a manifest.json references must exist (icons, popups, background,
 *   content scripts, new-tab overrides, web-accessible resources, DNR rules...).
 *   Files under a generated `dist/` folder are only required with --require-built,
 *   because bundles are produced by each package's build step and are git-ignored.
 *   A wildcard reference must match at least one real file: an existing empty
 *   folder is not enough.
 * - The checked paths are derived from APP_PLATFORMS, so a new app or platform is
 *   never silently unchecked.
 * - A platform manifest may not drop a permission the base app declares unless
 *   platforms/<p>/<app>/platform.json lists it in "removedPermissions".
 * - Firefox manifests must declare gecko.id, gecko.data_collection_permissions and a
 *   strict_min_version high enough for the APIs they use (content-script
 *   world:"MAIN" needs Firefox 128).
 *
 * Usage:
 *   node shared/scripts/check-manifests.mjs [--require-built]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS } from './platform-apps.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(__filename), '..', '..');

/**
 * Expands APP_PLATFORMS into the list of built manifests to check. Fails loudly when
 * the table is malformed or duplicated, instead of quietly checking fewer files.
 *
 * @param {Record<string, string[]>} [appPlatforms]
 * @returns {string[]}
 */
export function manifestPathsFrom(appPlatforms = APP_PLATFORMS) {
  const paths = [];
  for (const [app, platforms] of Object.entries(appPlatforms)) {
    if (!Array.isArray(platforms) || platforms.length === 0) {
      throw new Error(`platform-apps.mjs: app "${app}" lists no platforms, so its manifests would go unchecked`);
    }
    for (const platform of platforms) {
      if (typeof platform !== 'string' || !platform) {
        throw new Error(`platform-apps.mjs: app "${app}" has an invalid platform entry (${JSON.stringify(platform)})`);
      }
      paths.push(`dist/${platform}/${app}/manifest.json`);
    }
  }
  const expectedPairs = Object.values(appPlatforms).reduce((total, platforms) => total + platforms.length, 0);
  if (paths.length !== expectedPairs) {
    throw new Error(`derived ${paths.length} manifest paths but APP_PLATFORMS declares ${expectedPairs} app/platform pairs`);
  }
  if (new Set(paths).size !== paths.length) {
    throw new Error(`APP_PLATFORMS derives ${paths.length - new Set(paths).size} duplicate manifest path(s)`);
  }
  return paths.sort();
}

export const MANIFEST_PATHS = manifestPathsFrom();

const FIREFOX_MAIN_WORLD_MIN = 128;

function iconPaths(value) {
  if (!value) return [];
  if (typeof value === 'string') return [value];
  return Object.values(value).filter((entry) => typeof entry === 'string');
}

/**
 * Collects every package-relative file path referenced by a manifest.
 *
 * @param {object} manifest
 * @returns {string[]}
 */
export function referencedFiles(manifest) {
  const refs = [];
  const push = (...values) => values.flat().forEach((value) => typeof value === 'string' && value && refs.push(value));

  push(iconPaths(manifest.icons));
  for (const key of ['action', 'browser_action', 'page_action']) {
    const action = manifest[key];
    if (!action) continue;
    push(action.default_popup ?? [], iconPaths(action.default_icon));
  }

  const background = manifest.background ?? {};
  push(background.service_worker ?? [], background.scripts ?? [], background.page ?? []);

  for (const contentScript of manifest.content_scripts ?? []) {
    push(contentScript.js ?? [], contentScript.css ?? []);
  }

  for (const entry of manifest.web_accessible_resources ?? []) {
    push(typeof entry === 'string' ? entry : entry.resources ?? []);
  }

  push(Object.values(manifest.chrome_url_overrides ?? {}));
  push(manifest.options_ui?.page ?? [], manifest.options_page ?? [], manifest.devtools_page ?? []);
  push(manifest.side_panel?.default_path ?? [], manifest.sidebar_action?.default_panel ?? []);
  push(iconPaths(manifest.sidebar_action?.default_icon));
  push(manifest.sandbox?.pages ?? []);
  for (const ruleset of manifest.declarative_net_request?.rule_resources ?? []) {
    push(ruleset.path ?? []);
  }

  return [...new Set(refs.map((ref) => ref.replace(/^\//, '')))];
}

/**
 * Turns a manifest glob into a RegExp: `*` matches any run of characters (slashes
 * included, as in Chrome's web-accessible-resource patterns), `?` one character.
 */
function globToRegExp(glob) {
  let pattern = '^';
  for (const char of glob) {
    if (char === '*') pattern += '.*';
    else if (char === '?') pattern += '.';
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${pattern}$`);
}

/** Package-relative POSIX file paths under `dir`, recursion capped for safety. */
function listFiles(dir, prefix = '', budget = { left: 5000 }) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    if (budget.left <= 0) return out;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full, rel, budget));
    } else if (entry.isFile()) {
      budget.left -= 1;
      out.push(rel);
    }
  }
  return out;
}

/**
 * Resolves a manifest reference. A plain path must exist; a wildcard must resolve to
 * at least one real file, because `content/forum/*` used to pass while the whole
 * folder had been dropped from the build.
 */
function referenceExists(packageDir, ref) {
  const wildcardIndex = ref.search(/[*?]/);
  if (wildcardIndex === -1) {
    return fs.existsSync(path.join(packageDir, ref));
  }
  const fixedPart = ref.slice(0, ref.lastIndexOf('/', wildcardIndex) + 1);
  const baseDir = path.join(packageDir, fixedPart || '.');
  if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) return false;
  const pattern = globToRegExp(ref);
  return listFiles(baseDir, fixedPart).some((file) => pattern.test(file));
}

/**
 * A platform manifest must keep every base permission unless platform.json declares
 * the removal explicitly, so a platform patch cannot silently lose a capability the
 * app needs (e.g. Firefox dropping `offscreen` by accident).
 *
 * @returns {string[]} error messages
 */
function checkPermissionSuperset(relPath, manifest, rootDir) {
  const match = /^dist\/([^/]+)\/([^/]+)\/manifest\.json$/.exec(relPath.split(path.sep).join('/'));
  if (!match) return [];
  const [, platform, app] = match;
  if (!APP_PLATFORMS[app]?.includes(platform)) return [];

  const basePath = path.join(rootDir, 'shared', 'apps', app, 'manifest.json');
  if (!fs.existsSync(basePath)) return [`${relPath}: base manifest is missing: shared/apps/${app}/manifest.json`];

  let base;
  try {
    base = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  } catch (error) {
    return [`${relPath}: base manifest shared/apps/${app}/manifest.json is invalid (${error.message})`];
  }
  if (!Array.isArray(base.permissions) || base.permissions.length === 0) return [];

  const configPath = path.join(rootDir, 'platforms', platform, app, 'platform.json');
  let declaredRemovals = [];
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      declaredRemovals = Array.isArray(config.removedPermissions) ? config.removedPermissions : [];
    } catch (error) {
      return [`${relPath}: platforms/${platform}/${app}/platform.json is invalid (${error.message})`];
    }
  }

  const declared = new Set(manifest.permissions ?? []);
  const errors = [];
  for (const permission of base.permissions) {
    if (declared.has(permission) || declaredRemovals.includes(permission)) continue;
    errors.push(
      `${relPath}: permission "${permission}" from shared/apps/${app}/manifest.json is missing; keep it or declare it in platforms/${platform}/${app}/platform.json "removedPermissions"`
    );
  }
  return errors;
}

function isFirefoxManifest(relPath, manifest) {
  return relPath.startsWith('dist/firefoxz/') || Boolean(manifest.browser_specific_settings?.gecko);
}

/**
 * @param {string} relPath manifest path relative to the repo root
 * @param {{ requireBuilt?: boolean, rootDir?: string }} [options]
 * @returns {{ errors: string[], skipped: string[] }}
 */
export function checkManifest(relPath, { requireBuilt = false, rootDir = ROOT_DIR } = {}) {
  const errors = [];
  const skipped = [];
  const manifestPath = path.join(rootDir, relPath);
  const packageDir = path.dirname(manifestPath);

  if (!fs.existsSync(manifestPath)) {
    return { errors: [`${relPath}: manifest is missing`], skipped };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return { errors: [`${relPath}: invalid JSON (${error.message})`], skipped };
  }

  for (const ref of referencedFiles(manifest)) {
    if (referenceExists(packageDir, ref)) continue;
    if (!requireBuilt && /^dist\//.test(ref)) {
      skipped.push(`${relPath}: ${ref} (generated by build)`);
      continue;
    }
    errors.push(`${relPath}: referenced file is missing: ${ref}`);
  }

  errors.push(...checkPermissionSuperset(relPath, manifest, rootDir));

  if (isFirefoxManifest(relPath, manifest)) {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko?.id) errors.push(`${relPath}: missing browser_specific_settings.gecko.id`);
    if (!gecko?.data_collection_permissions) {
      errors.push(`${relPath}: missing browser_specific_settings.gecko.data_collection_permissions`);
    }
    const usesMainWorld = (manifest.content_scripts ?? []).some((script) => script.world === 'MAIN');
    const minMajor = Number.parseInt(String(gecko?.strict_min_version ?? '0'), 10) || 0;
    if (usesMainWorld && minMajor < FIREFOX_MAIN_WORLD_MIN) {
      errors.push(
        `${relPath}: content script world "MAIN" needs strict_min_version >= ${FIREFOX_MAIN_WORLD_MIN}.0 (found ${gecko?.strict_min_version ?? 'none'})`
      );
    }
  }

  return { errors, skipped };
}

export function checkAllManifests(options = {}) {
  const errors = [];
  const skipped = [];
  const expectedPairs = Object.values(APP_PLATFORMS).reduce((total, platforms) => total + platforms.length, 0);
  if (MANIFEST_PATHS.length !== expectedPairs) {
    errors.push(
      `manifest path list is out of sync: ${MANIFEST_PATHS.length} checked, APP_PLATFORMS declares ${expectedPairs} app/platform pairs`
    );
  }
  for (const relPath of MANIFEST_PATHS) {
    const result = checkManifest(relPath, options);
    errors.push(...result.errors);
    skipped.push(...result.skipped);
  }
  return { errors, skipped };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const { errors, skipped } = checkAllManifests({ requireBuilt: process.argv.includes('--require-built') });
  if (skipped.length) {
    console.log(`ℹ Skipped ${skipped.length} generated file reference(s); run with --require-built after building.`);
  }
  if (errors.length) {
    console.error(`✘ Manifest check failed (${errors.length}):\n- ${errors.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log(`✔ ${MANIFEST_PATHS.length} manifests OK: every referenced file exists and Firefox settings are valid.`);
  }
}
