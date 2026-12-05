import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { crc32, collectFiles, collectIncludes, writeZip, packZip, compareBytes, MissingIncludeError, RELEASE_EXCLUDES } from '../scripts/pack-zip.mjs';

function parseZip(filePath) {
  const buffer = readFileSync(filePath);

  let eocd = buffer.length - 22;
  while (eocd >= 0 && buffer.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  assert.ok(eocd >= 0, 'EOCD signature not found');

  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  let offset = centralOffset;

  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central header signature');
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;

    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const extraLocalLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + extraLocalLen;
    const compressedSize = buffer.readUInt32LE(localOffset + 18);
    const method = buffer.readUInt16LE(localOffset + 8);
    const payload = buffer.subarray(dataStart, dataStart + compressedSize);

    entries.push({
      name,
      isDirectory: name.endsWith('/'),
      method,
      payload: method === 8 ? inflateRawSync(payload) : payload
    });
  }
  return entries;
}

function makeFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'packzip-test-'));
  mkdirSync(path.join(dir, 'src', 'popup'), { recursive: true });
  mkdirSync(path.join(dir, 'assets', 'icons'), { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), '{"name":"test-extension","version":"1.0.0"}');
  writeFileSync(path.join(dir, 'src', 'popup', 'index.html'), '<!DOCTYPE html><html><body>Test</body></html>');
  writeFileSync(path.join(dir, 'src', 'popup', 'index.js'), 'console.log("hello browsez");');
  writeFileSync(path.join(dir, 'assets', 'icons', 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(path.join(dir, 'empty.txt'), '');
  writeFileSync(path.join(dir, 'test.md'), '# Markdown');
  return dir;
}

test('crc32 produces correct checksums', () => {
  assert.equal(crc32(Buffer.from('')), 0);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.from('hello world')), 0x0d4a1185);
});

test('collectFiles and writeZip produce spec-compliant archives with forward-slashes', async () => {
  const fixture = makeFixture();
  const output = path.join(fixture, 'archive.zip');
  try {
    const files = await collectFiles(fixture);
    await writeZip(output, files);

    const entries = parseZip(output);
    const names = entries.map((e) => e.name);

    assert.ok(names.includes('manifest.json'));
    assert.ok(names.includes('src/popup/index.html'));
    assert.ok(names.includes('src/popup/index.js'));
    assert.ok(names.includes('assets/icons/icon.png'));
    assert.ok(names.every((name) => !name.includes('\\')));
    assert.equal(names.filter((n) => n.endsWith('/')).length, 4);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('payloads round-trip cleanly with deflation', async () => {
  const fixture = makeFixture();
  const output = path.join(fixture, 'deflate.zip');
  try {
    const files = await collectFiles(fixture);
    await writeZip(output, files);

    const entries = parseZip(output);
    const byName = new Map(entries.map((e) => [e.name, e]));

    assert.equal(byName.get('manifest.json').payload.toString(), '{"name":"test-extension","version":"1.0.0"}');
    assert.equal(byName.get('src/popup/index.js').payload.toString(), 'console.log("hello browsez");');
    assert.deepEqual(Array.from(byName.get('assets/icons/icon.png').payload), [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(byName.get('empty.txt').payload.length, 0);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('packZip handles includes, excludes and high-level bundling', async () => {
  const fixture = makeFixture();
  const output = path.join(fixture, 'bundle.zip');
  try {
    const res = await packZip({
      rootDir: fixture,
      zipPath: output,
      includes: ['manifest.json', 'src'],
      excludes: ['.md']
    });

    assert.ok(res.entryCount > 0);
    assert.ok(res.byteSize > 0);
    assert.ok(res.names.includes('src/popup/index.js'));

    const entries = parseZip(output);
    const names = entries.map((e) => e.name);

    assert.ok(names.includes('manifest.json'));
    assert.ok(names.includes('src/popup/index.js'));
    assert.ok(!names.includes('assets/icons/icon.png')); // excluded by includes
    assert.ok(!names.includes('test.md')); // excluded
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('a missing include root is a hard error unless the caller opts into tolerance', async () => {
  const fixture = makeFixture();
  const output = path.join(fixture, 'broken.zip');
  try {
    // A renamed bundle folder used to ship a zip with no content script and every gate stayed green.
    await assert.rejects(
      () => packZip({ rootDir: fixture, zipPath: output, includes: ['manifest.json', 'content'] }),
      (error) => {
        assert.ok(error instanceof MissingIncludeError);
        assert.equal(error.include, 'content');
        assert.match(error.message, /include root not found: "content"/);
        return true;
      }
    );
    assert.equal(existsSync(output), false);

    // Tolerant mode stays available for callers that genuinely pack optional paths.
    const tolerant = await packZip({
      rootDir: fixture,
      zipPath: output,
      includes: ['manifest.json', 'content'],
      allowMissingIncludes: true
    });
    assert.deepEqual(tolerant.names.sort(), ['manifest.json']);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('include roots are collected in byte order, not locale order', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'packzip-sort-'));
  try {
    // Names localeCompare reorders but byte comparison does not ('ä' sorts as 'a'
    // in most locales, while its UTF-8 bytes are above 'z'). Case-only twins are
    // avoided so the test also holds on a case-insensitive filesystem.
    const names = ['z.txt', 'ä.txt', 'a.txt', 'b.txt'];
    for (const name of names) writeFileSync(path.join(dir, name), name);

    const collected = await collectIncludes(dir, [...names].reverse());
    const fileNames = collected.map((entry) => entry.name);
    assert.deepEqual(fileNames, [...names].sort(compareBytes));
    assert.deepEqual(fileNames, ['a.txt', 'b.txt', 'z.txt', 'ä.txt']);

    const first = path.join(dir, 'first.zip');
    const second = path.join(dir, 'second.zip');
    await writeZip(first, collected, { date: new Date(Date.UTC(2020, 0, 1)) });
    await writeZip(second, collected, { date: new Date(Date.UTC(2020, 0, 1)) });
    assert.equal(readFileSync(first).equals(readFileSync(second)), true);

    const entries = parseZip(first).map((entry) => entry.name);
    assert.deepEqual(entries, fileNames);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release packaging excludes git-ignored, machine-local files', async () => {
  assert.ok(RELEASE_EXCLUDES.includes('worker-config.local.js'));
  assert.ok(RELEASE_EXCLUDES.includes('node_modules'));

  const dir = mkdtempSync(path.join(os.tmpdir(), 'packzip-local-'));
  try {
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'src', 'app.js'), 'export const x = 1;');
    writeFileSync(path.join(dir, 'src', 'worker-config.local.js'), 'export const DEFAULT_WORKER_URL = "https://private";');
    const zipPath = path.join(dir, 'release.zip');
    const res = await packZip({ rootDir: dir, zipPath, includes: ['src'], excludes: RELEASE_EXCLUDES });
    assert.deepEqual(res.names, ['src/', 'src/app.js']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compareBytes orders by bytes and ignores the machine locale', () => {
  assert.ok(compareBytes('A.txt', 'a.txt') < 0);
  assert.ok(compareBytes('z.txt', 'ä.txt') < 0);
  assert.equal(compareBytes('same', 'same'), 0);
  const sorted = ['z', 'ä', 'a'].sort(compareBytes);
  assert.deepEqual(sorted, ['a', 'z', 'ä']);
  // Same order whatever the host locale is: byte order is locale-free.
  assert.deepEqual(['z', 'ä', 'a'].sort((a, b) => a.localeCompare(b, 'sv')), ['a', 'z', 'ä']);
});

test('collectFiles also sorts entries by byte order', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'packzip-collect-'));
  try {
    for (const name of ['z.txt', 'ä.txt', 'a.txt']) writeFileSync(path.join(dir, name), name);
    const names = (await collectFiles(dir)).map((entry) => entry.name);
    assert.deepEqual(names, ['a.txt', 'z.txt', 'ä.txt']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
