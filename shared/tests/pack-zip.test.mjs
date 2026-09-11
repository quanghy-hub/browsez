import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { crc32, collectFiles, collectIncludes, writeZip, packZip } from '../scripts/pack-zip.mjs';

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
