#!/usr/bin/env node
/**
 * Reproducible-build check for the mobile packages.
 *
 * Packs the same tree twice with a fixed SOURCE_DATE_EPOCH into two temporary
 * directories and compares the SHA-256 of every .zip. A mismatch means file
 * order, timestamps or mode bits leak into the archive, so two machines (or a
 * rebuild of an old release) produce different bytes for the same source.
 *
 * Signing is ephemeral on purpose: the .crx bytes contain the signature and a
 * throwaway key differs per run. The zip payload is what must be stable.
 *
 * Usage: node shared/scripts/check-reproducible.mjs
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EPOCH = '1700000000';

const hashFile = async (file) => {
    const digest = createHash('sha256');
    digest.update(await readFile(file));
    return digest.digest('hex');
};

const pack = async (outDir) => {
    await mkdir(outDir, { recursive: true });
    execFileSync(process.execPath, [path.join(ROOT_DIR, 'shared', 'scripts', 'pack-mobile.mjs'), outDir], {
        cwd: ROOT_DIR,
        stdio: 'pipe',
        env: {
            ...process.env,
            BROWSEZ_CRX_EPHEMERAL: '1',
            SOURCE_DATE_EPOCH: EPOCH,
            // The prebuild whitelist forwards TMPDIR; keep it inside the tree so a
            // stray temp file cannot land in the compare or in the system temp dir.
            TMPDIR: outDir,
        },
    });
};

const zipsIn = async (dir) => (await readdir(dir)).filter((name) => name.endsWith('.zip')).sort();

const main = async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'browsez-repro-'));
    const first = path.join(base, 'first');
    const second = path.join(base, 'second');
    try {
        await pack(first);
        await pack(second);

        const names = await zipsIn(first);
        const secondNames = await zipsIn(second);
        if (names.length === 0) throw new Error('no .zip produced; pack-mobile.mjs wrote nothing');
        if (names.join() !== secondNames.join()) {
            throw new Error(`zip sets differ:\n  ${names.join(', ')}\n  ${secondNames.join(', ')}`);
        }

        let failed = 0;
        for (const name of names) {
            const a = await hashFile(path.join(first, name));
            const b = await hashFile(path.join(second, name));
            if (a === b) {
                console.log(`✔ ${name}  ${a.slice(0, 16)}…`);
            } else {
                failed += 1;
                console.error(`✖ ${name} differs\n    ${a}\n    ${b}`);
            }
        }
        if (failed > 0) {
            console.error(`\n${failed} package(s) are not reproducible.`);
            process.exitCode = 1;
            return;
        }
        console.log(`\n✔ ${names.length} package(s) reproducible with SOURCE_DATE_EPOCH=${EPOCH}.`);
    } finally {
        await rm(base, { recursive: true, force: true });
    }
};

main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
