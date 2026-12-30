#!/usr/bin/env node
/**
 * Compares dist-mobile/release.json against the currently published release.json
 * (optional) and platforms/mobile/versions.json baseline. Fails on downgrades or
 * changed extension payloads that kept an equal version.
 *
 * Usage:
 *   node shared/scripts/check-mobile-release.mjs --current dist-mobile/release.json \
 *     [--previous prev-release.json] [--versions platforms/mobile/versions.json] \
 *     [--github-output "$GITHUB_OUTPUT"]
 */

import { appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { evaluatePublishedRelease, loadPublishedVersions } from './pack-mobile.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function main() {
  const { values } = parseArgs({
    options: {
      current: { type: 'string' },
      previous: { type: 'string' },
      versions: { type: 'string' },
      'github-output': { type: 'string' },
    },
  });

  if (!values.current) {
    console.error('Cần --current <dist-mobile/release.json>');
    process.exit(1);
  }

  const currentRelease = JSON.parse(await readFile(values.current, 'utf8'));
  let previousRelease = null;
  if (values.previous && existsSync(values.previous)) {
    previousRelease = JSON.parse(await readFile(values.previous, 'utf8'));
  }
  const versionsPath = values.versions || path.join(ROOT_DIR, 'platforms', 'mobile', 'versions.json');
  const publishedVersions = await loadPublishedVersions(versionsPath);

  const result = evaluatePublishedRelease({ currentRelease, previousRelease, publishedVersions });
  if (result.changed.length) {
    console.log(`Changed:   ${result.changed.join(', ')}`);
  }
  if (result.unchanged.length) {
    console.log(`Unchanged: ${result.unchanged.join(', ')}`);
  }
  if (result.errors.length) {
    for (const err of result.errors) {
      console.error(`::error::${err}`);
    }
    process.exit(1);
  }

  if (values['github-output']) {
    const lines = [
      `needs_publish=${result.needsPublish ? 'true' : 'false'}`,
      `changed=${result.changed.join(', ')}`,
    ];
    await appendFile(values['github-output'], `${lines.join('\n')}\n`, 'utf8');
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
