import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScripts } from '../scripts/app-scripts.mjs';
import { APP_PLATFORMS, FIREFOX_XPI_INCLUDES, REQUIRED_APP_SCRIPTS } from '../scripts/platform-apps.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readPackageJson = (app) =>
  JSON.parse(readFileSync(path.join(repoRoot, 'shared', 'apps', app, 'package.json'), 'utf8'));

test('every app in APP_PLATFORMS declares the npm scripts it owes', () => {
  for (const app of Object.keys(APP_PLATFORMS)) {
    assert.ok(Array.isArray(REQUIRED_APP_SCRIPTS[app]), `${app} needs a REQUIRED_APP_SCRIPTS entry`);
    assert.ok(REQUIRED_APP_SCRIPTS[app].includes('lint'), `${app} must be linted`);
  }
});

test('the real apps provide every required script', () => {
  for (const script of ['lint', 'typecheck', 'test']) {
    const { errors } = auditScripts({
      script,
      apps: Object.keys(APP_PLATFORMS),
      requiredForApp: (app) => REQUIRED_APP_SCRIPTS[app],
      readPackageJson,
    });
    assert.deepEqual(errors, [], `npm run ${script} must not skip a required app`);
  }
});

test('a dropped lint script fails instead of turning npm run lint green', () => {
  const packages = {
    gesture: { scripts: { lint: 'eslint .' } },
    homepage: { scripts: { lint: 'eslint .' } },
  };
  const apps = ['gesture', 'homepage'];
  const requiredForApp = () => ['lint'];

  assert.deepEqual(
    auditScripts({ script: 'lint', apps, requiredForApp, readPackageJson: (app) => packages[app] }),
    { run: ['gesture', 'homepage'], skipped: [], errors: [] }
  );

  delete packages.homepage.scripts.lint;
  const { run, errors } = auditScripts({ script: 'lint', apps, requiredForApp, readPackageJson: (app) => packages[app] });
  assert.deepEqual(run, ['gesture']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /homepage: package\.json has no "lint" script/);
});

test('a script an app is not required to have is skipped, not failed', () => {
  const packages = { gesture: { scripts: { lint: 'eslint .', typecheck: 'tsc --noEmit' } }, session: { scripts: {} } };
  const { run, skipped, errors } = auditScripts({
    script: 'typecheck',
    apps: ['gesture', 'session'],
    requiredForApp: (app) => (app === 'gesture' ? ['lint', 'typecheck'] : ['lint']),
    readPackageJson: (app) => packages[app],
  });
  assert.deepEqual(run, ['gesture']);
  assert.deepEqual(skipped, ['session']);
  assert.deepEqual(errors, []);
});

test('an app without a REQUIRED_APP_SCRIPTS entry cannot pass unchecked', () => {
  const { errors } = auditScripts({
    script: 'lint',
    apps: ['brand-new'],
    requiredForApp: () => undefined,
    readPackageJson: () => ({ scripts: { lint: 'eslint .' } }),
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no REQUIRED_APP_SCRIPTS entry/);
});

test('every Firefox app has an include whitelist that ships the manifest, not the repo', () => {
  const firefoxApps = Object.entries(APP_PLATFORMS)
    .filter(([, platforms]) => platforms.includes('firefoxz'))
    .map(([app]) => app);
  assert.ok(firefoxApps.length > 0);

  for (const app of firefoxApps) {
    const includes = FIREFOX_XPI_INCLUDES[app];
    assert.ok(Array.isArray(includes) && includes.length > 0, `${app} needs a FIREFOX_XPI_INCLUDES entry`);
    assert.ok(includes.includes('manifest.json'), `${app} must ship manifest.json`);

    for (const junk of ['package.json', 'package-lock.json', 'tests', 'scripts', '.gitignore', 'worker-config.local.js']) {
      assert.equal(includes.includes(junk), false, `${app} .xpi must not include ${junk}`);
    }
  }
});
