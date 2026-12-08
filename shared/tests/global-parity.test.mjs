/**
 * Guards the ESM/IIFE twins: every name an ESM kit entry exports must also be
 * exposed by the hand-maintained global build (the classic-script copy apps load
 * without a module loader).
 *
 * The IIFE may expose extra helpers on purpose; only ESM exports missing from
 * the global object fail.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHARED_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KITS = ['foundation-kit', 'popup-kit', 'toast-kit', 'url-kit', 'storage-kit'];
const IDENT = '[A-Za-z_$][\\w$]*';

/** Removes block comments and whole-line // comments, leaving strings intact. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Index of the closing bracket matching source[openIndex], skipping strings. */
function findBalanced(source, openIndex, open = '{', close = '}') {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Splits text on commas that are not nested in brackets or strings. */
function splitTopLevel(text) {
  const parts = [];
  const stack = [];
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ')' || ch === ']' || ch === '}') stack.pop();
    else if (ch === ',' && stack.length === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Index of target at the top level of text, or -1. */
function topLevelIndex(text, target) {
  const stack = [];
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ')' || ch === ']' || ch === '}') stack.pop();
    else if (ch === target && stack.length === 0) return i;
  }
  return -1;
}

/** End of a variable declaration (top-level semicolon, or the next line). */
function declarationEnd(source, start) {
  const stack = [];
  let quote = null;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (ch === ')' || ch === ']' || ch === '}') stack.pop();
    else if (ch === ';' && stack.length === 0) return i;
    else if (ch === '\n' && stack.length === 0) return i;
  }
  return source.length;
}

/** Collects the names bound by an export declaration's binding pattern. */
function collectBindingNames(binding, names) {
  const text = binding.trim();
  if (!text) return;

  if (text.startsWith('{') || text.startsWith('[')) {
    const open = text[0];
    const close = open === '{' ? '}' : ']';
    const end = findBalanced(text, 0, open, close);
    const body = text.slice(1, end < 0 ? undefined : end);
    for (const entry of splitTopLevel(body)) {
      let item = entry.trim();
      if (!item) continue;
      if (item.startsWith('...')) {
        collectBindingNames(item.slice(3), names);
        continue;
      }
      const equals = topLevelIndex(item, '=');
      if (equals >= 0) item = item.slice(0, equals).trim();
      const colon = topLevelIndex(item, ':');
      collectBindingNames(colon >= 0 ? item.slice(colon + 1) : item, names);
    }
    return;
  }

  const match = text.match(new RegExp(`^${IDENT}`));
  if (match) names.add(match[0]);
}

/** ESM export names of a file, following relative `export * from` re-exports. */
function esmExportNames(file, seen = new Set()) {
  const absolute = path.resolve(file);
  if (seen.has(absolute)) return new Set();
  seen.add(absolute);

  const source = stripComments(readFileSync(absolute, 'utf8'));
  const names = new Set();

  for (const match of source.matchAll(new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s*\\*?\\s*(${IDENT})`, 'g'))) {
    names.add(match[1]);
  }
  for (const match of source.matchAll(new RegExp(`\\bexport\\s+class\\s+(${IDENT})`, 'g'))) {
    names.add(match[1]);
  }
  for (const match of source.matchAll(/\bexport\s+(?:const|let|var)\s+/g)) {
    const start = match.index + match[0].length;
    const declaration = source.slice(start, declarationEnd(source, start));
    for (const declarator of splitTopLevel(declaration)) {
      const equals = topLevelIndex(declarator, '=');
      collectBindingNames(equals >= 0 ? declarator.slice(0, equals) : declarator, names);
    }
  }
  for (const match of source.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const specifier of match[1].split(',')) {
      const [imported, exported] = specifier.trim().split(/\s+as\s+/);
      if (imported) names.add((exported || imported).trim());
    }
  }
  for (const match of source.matchAll(/\bexport\s*\*\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const target = path.resolve(path.dirname(absolute), match[1]);
    if (existsSync(target)) {
      for (const name of esmExportNames(target, seen)) names.add(name);
    }
  }
  if (/\bexport\s+default\b/.test(source)) names.add('default');

  return names;
}

/** Names an IIFE exposes on its global object(s), from object literals and X.y assignments. */
function globalExportNames(file) {
  const source = stripComments(readFileSync(file, 'utf8'));
  const names = new Set();
  const globalObjects = new Set();

  for (const match of source.matchAll(new RegExp(`\\b(?:globalThis|window|self)\\.(${IDENT})\\s*=`, 'g'))) {
    globalObjects.add(match[1]);
    const rest = source.slice(match.index + match[0].length);
    const objectStart = rest.match(/^\s*\{/);
    if (!objectStart) continue;
    const openIndex = match.index + match[0].length + objectStart[0].lastIndexOf('{');
    const closeIndex = findBalanced(source, openIndex);
    if (closeIndex < 0) continue;
    for (const entry of splitTopLevel(source.slice(openIndex + 1, closeIndex))) {
      const text = entry.trim();
      if (!text || text.startsWith('...')) continue;
      const key = text.match(new RegExp(`^(?:async\\s+)?(?:(?:get|set)\\s+)?(${IDENT})\\s*(?=[:=(,]|$)`));
      if (key) names.add(key[1]);
    }
  }

  for (const objectName of globalObjects) {
    for (const match of source.matchAll(new RegExp(`\\b${objectName.replace(/\$/g, '\\$')}\\.(${IDENT})\\s*=`, 'g'))) {
      names.add(match[1]);
    }
  }
  for (const match of source.matchAll(new RegExp(`\\b(?:globalThis|window|self)\\.(${IDENT})\\.(${IDENT})\\s*=`, 'g'))) {
    names.add(match[2]);
  }

  // Object.assign(globalThis.X, { ... })
  for (const match of source.matchAll(new RegExp(`\\bObject\\.assign\\s*\\(\\s*(?:globalThis|window|self)\\.(${IDENT})\\s*,\\s*\\{`, 'g'))) {
    globalObjects.add(match[1]);
    const openIndex = match.index + match[0].lastIndexOf('{');
    const closeIndex = findBalanced(source, openIndex);
    if (closeIndex < 0) continue;
    for (const entry of splitTopLevel(source.slice(openIndex + 1, closeIndex))) {
      const key = entry.trim().match(new RegExp(`^(?:async\\s+)?(?:(?:get|set)\\s+)?(${IDENT})\\s*(?=[:=(,]|$)`));
      if (key) names.add(key[1]);
    }
  }

  return names;
}

/** Finds the ESM entry and its global twin in a kit directory. */
function findPair(kit) {
  const dir = path.join(SHARED_ROOT, kit);
  const esm = path.join(dir, 'index.js');
  if (!existsSync(esm)) return null;

  let globalFile = path.join(dir, 'index.global.js');
  if (!existsSync(globalFile)) {
    // popup-kit/index.js is a barrel: pair it with the global build of the
    // module it re-exports (popup-core.js -> popup-core.global.js).
    const source = stripComments(readFileSync(esm, 'utf8'));
    for (const match of source.matchAll(/\bexport\s*\*\s*from\s*['"](\.[^'"]+)['"]/g)) {
      const candidate = `${path.resolve(dir, match[1]).replace(/\.js$/, '')}.global.js`;
      if (existsSync(candidate)) {
        globalFile = candidate;
        break;
      }
    }
  }
  if (!existsSync(globalFile)) {
    const candidates = readdirSync(dir).filter((name) => name.endsWith('.global.js'));
    if (candidates.length !== 1) return null;
    globalFile = path.join(dir, candidates[0]);
  }
  return { esm, global: globalFile };
}

for (const kit of KITS) {
  test(`${kit}: the global build exposes every ESM export`, () => {
    const pair = findPair(kit);
    assert.ok(pair, `${kit} has an ESM entry and a global build`);

    const esmExports = [...esmExportNames(pair.esm)].sort();
    const globalExports = [...globalExportNames(pair.global)].sort();
    assert.ok(esmExports.length > 0, `${kit}: ESM entry exports at least one name`);
    assert.ok(globalExports.length > 0, `${kit}: global build exposes at least one name`);

    const missing = esmExports.filter((name) => !globalExports.includes(name));
    assert.deepEqual(
      missing,
      [],
      `${kit} (${path.relative(SHARED_ROOT, pair.global)}): missing ${missing.join(', ') || 'nothing'}; ` +
        `ESM [${esmExports.join(', ')}], global [${globalExports.join(', ')}]`,
    );
  });
}
