/**
 * Pure Node.js zero-dependency cross-platform ZIP packager.
 *
 * Guarantees spec-compliant archives with forward-slash ('/') path separators,
 * resolving extraction failures on Android/Linux caused by Windows backslashes.
 * Supports Deflate compression via Node's built-in zlib.deflateRawSync.
 */

import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let crcTable;
export function getCrcTable() {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  return crcTable;
}

export function crc32(buffer) {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = table[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Locale-independent string comparison (byte order). `localeCompare` reorders
 * names differently per machine locale, which changes zip entry order and with
 * it the archive bytes and every published SHA256.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareBytes(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Thrown when an include root (e.g. `src` or `content`) is not in the package.
 * Silent skips ship a zip that loads in no browser and still passes every gate.
 */
export class MissingIncludeError extends Error {
  constructor(item, rootDir) {
    super(`include root not found: "${item}" in ${rootDir}`);
    this.name = 'MissingIncludeError';
    this.include = item;
    this.rootDir = rootDir;
  }
}

export function dosDateTime(date = new Date()) {
  // UTC fields keep entry timestamps identical regardless of the build machine's timezone.
  const dosTime =
    ((date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      Math.floor(date.getUTCSeconds() / 2)) &
    0xffff;
  const dosDate =
    (((date.getUTCFullYear() - 1980) << 9) |
      ((date.getUTCMonth() + 1) << 5) |
      date.getUTCDate()) &
    0xffff;
  return { dosTime, dosDate };
}

/**
 * Timestamp stamped on every zip entry so rebuilding the same commit yields
 * byte-identical archives (and stable SHA256SUMS). Order: SOURCE_DATE_EPOCH,
 * then the HEAD commit time, then a fixed epoch when git is unavailable.
 *
 * @param {string} [cwd]
 * @returns {Date}
 */
export function resolveBuildDate(cwd = process.cwd()) {
  const epoch = Number.parseInt(process.env.SOURCE_DATE_EPOCH ?? '', 10);
  if (Number.isFinite(epoch) && epoch > 0) return new Date(epoch * 1000);
  try {
    const commitTime = execFileSync('git', ['log', '-1', '--format=%ct'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const seconds = Number.parseInt(commitTime, 10);
    if (Number.isFinite(seconds) && seconds > 0) return new Date(seconds * 1000);
  } catch {
    // Not a git checkout: fall through to the fixed epoch.
  }
  return new Date(Date.UTC(1980, 0, 1));
}

/**
 * Names never shipped in an extension package: OS/editor junk, dependencies,
 * and test-only kits that are symlinked into src/shared for unit tests.
 *
 * Release packaging (pack-mobile, install-firefox) must pass an explicit
 * `includes` whitelist instead of packing the whole app root: the built folder
 * still holds package.json, lockfiles, tests and machine-local files such as
 * homepage-constants/worker-config.local.js, which CI never has (the same commit
 * would then hash differently on a dev machine and on a runner). RELEASE_EXCLUDES
 * drops the local-only files that live inside an included folder.
 */
export const DEFAULT_EXCLUDES = Object.freeze(['.DS_Store', 'Thumbs.db', 'node_modules', '.git', 'test-kit']);

/**
 * Names never shipped in a published artifact (zip, crx, xpi), on top of
 * DEFAULT_EXCLUDES. `worker-config.local.js` is git-ignored and holds a personal
 * worker URL: CI does not have it, so including it locally would make the same
 * commit hash differently on a dev machine and on a runner. The runtime import of
 * that file already handles it being absent.
 */
export const RELEASE_EXCLUDES = Object.freeze([...DEFAULT_EXCLUDES, 'worker-config.local.js']);

/**
 * Recursively collects files and directories under dir.
 * Always generates POSIX '/' path separators.
 *
 * @param {string} dir Absolute directory path.
 * @param {string} base Relative path prefix (forward slashes).
 * @param {object} [options]
 * @param {Set<string>|Array<string>} [options.excludes] Directory or file names/extensions to exclude.
 * @param {(name: string, isDir: boolean) => boolean} [options.filter] Custom filter function.
 * @returns {Promise<Array<{name: string, directory: boolean, data?: Buffer, path?: string}>>}
 */
export async function collectFiles(dir, base = '', options = {}) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => compareBytes(a.name, b.name));

  const excludes = new Set([...DEFAULT_EXCLUDES, ...(options.excludes ?? [])]);

  for (const entry of entries) {
    if (excludes.has(entry.name) || excludes.has(path.extname(entry.name))) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);
    const name = base ? `${base}/${entry.name}` : entry.name;
    const fileStat = await stat(fullPath);
    const isDir = fileStat.isDirectory();

    if (options.filter && !options.filter(entry.name, isDir)) {
      continue;
    }

    if (isDir) {
      out.push({ name: `${name}/`, directory: true, path: fullPath });
      const children = await collectFiles(fullPath, name, options);
      out.push(...children);
    } else {
      const data = await readFile(fullPath);
      out.push({ name, directory: false, data, path: fullPath });
    }
  }
  return out;
}

/**
 * Collects files from multiple included root entries (e.g. ['manifest.json', 'src', 'assets']).
 *
 * @param {string} rootDir
 * @param {string[]} includes
 * @param {object} [options]
 * @param {boolean} [options.allowMissingIncludes=false] Skip include roots that do
 *   not exist instead of throwing MissingIncludeError. Only for callers that
 *   deliberately pack an optional set of paths; never for release artifacts.
 * @returns {Promise<Array<{name: string, directory: boolean, data?: Buffer, path?: string}>>}
 */
export async function collectIncludes(rootDir, includes, options = {}) {
  const out = [];
  const sortedIncludes = [...includes].sort(compareBytes);

  for (const item of sortedIncludes) {
    const fullPath = path.join(rootDir, item);
    if (!existsSync(fullPath)) {
      if (options.allowMissingIncludes) continue;
      throw new MissingIncludeError(item, rootDir);
    }

    const fileStat = await stat(fullPath);
    if (fileStat.isDirectory()) {
      out.push({ name: `${item}/`, directory: true, path: fullPath });
      const children = await collectFiles(fullPath, item, options);
      out.push(...children);
    } else {
      if (options.excludes && (options.excludes.includes?.(item) || options.excludes.has?.(item))) {
        continue;
      }
      const data = await readFile(fullPath);
      out.push({ name: item, directory: false, data, path: fullPath });
    }
  }
  return out;
}

/**
 * Writes a valid ZIP archive (local headers + central directory + EOCD).
 *
 * @param {string} zipPath Output zip file path.
 * @param {Array<{name: string, directory?: boolean, data?: Buffer, path?: string}>} files
 * @param {object} [options]
 * @param {boolean} [options.storeOnly=false] Store files uncompressed instead of deflating.
 * @param {Date} [options.date] Entry timestamp; defaults to resolveBuildDate().
 * @returns {Promise<{ zipPath: string, entryCount: number, byteSize: number, names: string[] }>}
 */
export async function writeZip(zipPath, files, options = {}) {
  const chunks = [];
  const centralRecords = [];
  let offset = 0;

  const { dosTime, dosDate } = dosDateTime(options.date ?? resolveBuildDate(path.dirname(zipPath)));
  const storeOnly = Boolean(options.storeOnly);

  for (const file of files) {
    let normalizedName = file.name.replace(/\\/g, '/');
    if (file.directory && !normalizedName.endsWith('/')) {
      normalizedName += '/';
    }

    let raw = file.data;
    if (!raw && file.path && !file.directory) {
      raw = await readFile(file.path);
    }
    if (!raw) {
      raw = Buffer.alloc(0);
    }

    const isDir = Boolean(file.directory);
    const compressed = isDir || storeOnly ? raw : deflateRawSync(raw);
    const method = isDir || storeOnly ? 0 : 8;
    const crc = isDir ? 0 : crc32(raw);
    const uncompressedSize = raw.length;
    const compressedSize = compressed.length;
    const versionNeeded = method === 8 ? 20 : 10;
    const nameBuffer = Buffer.from(normalizedName, 'utf8');

    // Local file header (30 bytes + name + payload)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(versionNeeded, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedSize, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field len

    chunks.push(localHeader, nameBuffer, compressed);

    centralRecords.push({
      nameBuffer,
      method,
      crc,
      versionNeeded,
      compressedSize,
      uncompressedSize,
      localOffset: offset,
      dosTime,
      dosDate,
      directory: isDir
    });

    offset += localHeader.length + nameBuffer.length + compressedSize;
  }

  const centralOffset = offset;
  for (const record of centralRecords) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); // central directory signature
    header.writeUInt16LE(20, 4); // version made by (2.0)
    header.writeUInt16LE(record.versionNeeded, 6);
    header.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    header.writeUInt16LE(record.method, 10);
    header.writeUInt16LE(record.dosTime, 12);
    header.writeUInt16LE(record.dosDate, 14);
    header.writeUInt32LE(record.crc, 16);
    header.writeUInt32LE(record.compressedSize, 20);
    header.writeUInt32LE(record.uncompressedSize, 24);
    header.writeUInt16LE(record.nameBuffer.length, 28);
    header.writeUInt16LE(0, 30); // extra field length
    header.writeUInt16LE(0, 32); // comment length
    header.writeUInt16LE(0, 34); // disk number start
    header.writeUInt16LE(0, 36); // internal attributes
    header.writeUInt32LE(record.directory ? 0x10 : 0, 38); // external attributes (0x10 = directory)
    header.writeUInt32LE(record.localOffset, 42);

    chunks.push(header, record.nameBuffer);
    offset += header.length + record.nameBuffer.length;
  }

  const centralSize = offset - centralOffset;

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central directory start disk
  eocd.writeUInt16LE(centralRecords.length, 8); // entries on this disk
  eocd.writeUInt16LE(centralRecords.length, 10); // total entries
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length
  chunks.push(eocd);

  const finalBuffer = Buffer.concat(chunks);
  await mkdir(path.dirname(zipPath), { recursive: true });
  await writeFile(zipPath, finalBuffer);

  return {
    zipPath,
    entryCount: files.length,
    byteSize: finalBuffer.length,
    names: files.map((file) => file.name.replace(/\\/g, '/'))
  };
}

/**
 * High-level pack helper.
 *
 * @param {object} options
 * @param {string} options.rootDir Root directory of extension
 * @param {string} options.zipPath Destination zip file
 * @param {string[]} [options.includes] Top-level files/dirs to include
 * @param {string[]|Set<string>} [options.excludes] Items to exclude
 * @param {boolean} [options.storeOnly=false]
 * @param {boolean} [options.allowMissingIncludes=false] See collectIncludes.
 * @returns {Promise<{ zipPath: string, entryCount: number, byteSize: number, names: string[] }>}
 */
export async function packZip(options) {
  const { rootDir, zipPath, includes, excludes, storeOnly, date, allowMissingIncludes } = options;
  if (!rootDir || !zipPath) {
    throw new Error('packZip requires rootDir and zipPath');
  }

  let files;
  if (includes && includes.length > 0) {
    files = await collectIncludes(rootDir, includes, { excludes, allowMissingIncludes });
  } else {
    files = await collectFiles(rootDir, '', { excludes });
  }

  return writeZip(zipPath, files, { storeOnly, date: date ?? resolveBuildDate(rootDir) });
}

// CLI runner
async function main() {
  const args = process.argv.slice(2);
  const allowMissingIncludes = args.includes('--allow-missing-includes');
  const positional = args.filter((arg) => arg !== '--allow-missing-includes');
  if (positional.length < 2) {
    console.log('Usage: node pack-zip.mjs <rootDir> <outputZip> [includes...] [--allow-missing-includes]');
    process.exit(1);
  }

  const rootDir = path.resolve(positional[0]);
  const zipPath = path.resolve(positional[1]);
  const includes = positional.slice(2);

  const result = await packZip({
    rootDir,
    zipPath,
    includes: includes.length > 0 ? includes : undefined,
    allowMissingIncludes
  });

  console.log(`✔ Packed ${result.entryCount} entries to ${result.zipPath} (${(result.byteSize / 1024).toFixed(1)} KB)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('Packaging error:', err);
    process.exit(1);
  });
}
