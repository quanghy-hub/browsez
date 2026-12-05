#!/usr/bin/env node
/**
 * Run an npm script in every app that must define it, e.g. `node shared/scripts/app-scripts.mjs lint`.
 * Each app keeps its own package.json, lockfile and eslint config under shared/apps/<app>.
 *
 * A missing script is a failure, not a skip: an app that silently dropped its lint
 * script used to make `npm run lint` green. REQUIRED_APP_SCRIPTS in
 * platform-apps.mjs says which scripts each app owes; a script an app is not
 * required to have is reported as skipped.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS, REQUIRED_APP_SCRIPTS } from './platform-apps.mjs';

/**
 * Decides which apps must run `script` and which ones are legitimately without it.
 *
 * @param {object} options
 * @param {string} options.script npm script name
 * @param {string[]} options.apps apps in APP_PLATFORMS
 * @param {(app: string) => string[]|undefined} options.requiredForApp REQUIRED_APP_SCRIPTS lookup
 * @param {(app: string) => { scripts?: Record<string, string> }} options.readPackageJson
 * @returns {{ run: string[], skipped: string[], errors: string[] }}
 */
export function auditScripts({ script, apps, requiredForApp, readPackageJson }) {
  const run = [];
  const skipped = [];
  const errors = [];
  for (const app of apps) {
    const pkg = readPackageJson(app);
    const required = requiredForApp(app);
    if (!Array.isArray(required)) {
      errors.push(`${app}: no REQUIRED_APP_SCRIPTS entry in shared/scripts/platform-apps.mjs, so its "${script}" script cannot be verified`);
      continue;
    }
    if (!pkg?.scripts?.[script]) {
      if (required.includes(script)) {
        errors.push(`${app}: package.json has no "${script}" script but shared/scripts/platform-apps.mjs requires it`);
      } else {
        skipped.push(app);
      }
      continue;
    }
    run.push(app);
  }
  return { run, skipped, errors };
}

function main() {
  const script = process.argv[2];
  if (!script) {
    console.error('usage: node shared/scripts/app-scripts.mjs <script>');
    process.exit(2);
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const apps = Object.keys(APP_PLATFORMS);
  const { run, skipped, errors } = auditScripts({
    script,
    apps,
    requiredForApp: (app) => REQUIRED_APP_SCRIPTS[app],
    readPackageJson: (app) => JSON.parse(fs.readFileSync(path.join(repoRoot, 'shared', 'apps', app, 'package.json'), 'utf8')),
  });

  for (const message of errors) console.error(`✘ ${message}`);
  for (const app of skipped) console.log(`– ${app}: no "${script}" script (not required for this app)`);

  let failures = errors.length;
  for (const app of run) {
    console.log(`▶ ${app}: npm run ${script}`);
    const result = spawnSync('npm', ['run', script], {
      cwd: path.join(repoRoot, 'shared', 'apps', app),
      stdio: 'inherit',
    });
    if (result.status !== 0) failures++;
  }

  if (run.length === 0 && skipped.length + errors.length === 0) console.log(`no app defines "${script}"`);
  process.exit(failures > 0 ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
