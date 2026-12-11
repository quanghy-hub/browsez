#!/usr/bin/env node
/**
 * Generate the classic-script (.global.js) twins from their ESM sources.
 *
 * Each pair is transformed mechanically: leading `export` keywords are
 * stripped, `export { ... }` lists are removed, and the collected exported
 * names are assigned to `globalThis.<GlobalName>` inside an IIFE. Sources
 * using features that cannot survive in a classic script (imports,
 * re-exports, `export default`, `import.meta`, top-level await, dynamic
 * import) are skipped loudly instead of being mangled silently.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const IDENT = '[A-Za-z_$][\\w$]*';

const PAIRS = [
  { src: 'shared/foundation-kit/index.js', out: 'shared/foundation-kit/index.global.js', global: 'BrowsezFoundation' },
  { src: 'shared/storage-kit/index.js', out: 'shared/storage-kit/index.global.js', global: 'BrowsezStorage' },
  { src: 'shared/toast-kit/index.js', out: 'shared/toast-kit/index.global.js', global: 'BrowsezToast' },
  { src: 'shared/url-kit/index.js', out: 'shared/url-kit/index.global.js', global: 'BrowsezUrl' },
  { src: 'shared/media-detector/index.js', out: 'shared/media-detector/index.global.js', global: 'BrowsezMedia' },
  { src: 'shared/offscreen-runtime/index.js', out: 'shared/offscreen-runtime/index.global.js', global: 'BrowsezOffscreen' },
  { src: 'shared/popup-kit/popup-core.js', out: 'shared/popup-kit/popup-core.global.js', global: 'BrowsezPopup' },
  {
    src: 'shared/sync-core/client.js',
    out: 'shared/sync-core/client.global.js',
    global: 'BrowsezSyncCore',
    extraAssignments: [
      '// Also expose helpers globally for seamless backward compatibility',
      "if (typeof globalThis.sanitizeHeaderValue === 'undefined') {",
      '  globalThis.sanitizeHeaderValue = sanitizeHeaderValue;',
      '}',
      "if (typeof globalThis.normalizeWorkerUrl === 'undefined') {",
      '  globalThis.normalizeWorkerUrl = normalizeWorkerUrl;',
      '}',
    ].join('\n'),
  },
];

/** Returns a skip reason when the source cannot be transformed safely. */
function skipReason(source) {
  if (/^import\s/m.test(source)) return 'contains a top-level import declaration';
  if (/\bexport\s*(?:\*|\{[^}]*\})\s*from\b/.test(source)) return 'contains a re-export (export ... from)';
  if (/\bexport\s*\*/.test(source)) return 'contains an export * statement';
  if (/\bexport\s+default\b/.test(source)) return 'contains export default';
  if (/import\.meta/.test(source)) return 'contains import.meta';
  if (/\bimport\s*\(/.test(source)) return 'contains a dynamic import()';
  if (/^await\s/m.test(source)) return 'contains top-level await';
  return null;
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
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === open) depth += 1;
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

/** Collects the names bound by a binding pattern into `entries` (in order). */
function collectBindingNames(binding, entries) {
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
        collectBindingNames(item.slice(3), entries);
        continue;
      }
      const equals = topLevelIndex(item, '=');
      if (equals >= 0) item = item.slice(0, equals).trim();
      const colon = topLevelIndex(item, ':');
      collectBindingNames(colon >= 0 ? item.slice(colon + 1) : item, entries);
    }
    return;
  }

  const match = text.match(new RegExp(`^${IDENT}`));
  if (match) entries.push({ local: match[0], exported: match[0] });
}

/** Exported names of the source, as {local, exported} pairs in source order. */
function collectExports(source) {
  const events = [];

  for (const match of source.matchAll(new RegExp(`^export\\s+(?:async\\s+)?function\\s*\\*?\\s*(${IDENT})`, 'gm'))) {
    events.push({ index: match.index, entries: [{ local: match[1], exported: match[1] }] });
  }
  for (const match of source.matchAll(new RegExp(`^export\\s+class\\s+(${IDENT})`, 'gm'))) {
    events.push({ index: match.index, entries: [{ local: match[1], exported: match[1] }] });
  }
  for (const match of source.matchAll(/^export\s+(?:const|let|var)\s+/gm)) {
    const start = match.index + match[0].length;
    const declaration = source.slice(start, declarationEnd(source, start));
    const entries = [];
    for (const declarator of splitTopLevel(declaration)) {
      const equals = topLevelIndex(declarator, '=');
      collectBindingNames(equals >= 0 ? declarator.slice(0, equals) : declarator, entries);
    }
    events.push({ index: match.index, entries });
  }
  for (const match of source.matchAll(/^export\s*\{([^}]*)\};?/gm)) {
    const entries = [];
    for (const specifier of match[1].split(',')) {
      const [localPart, exportedPart] = specifier.trim().split(/\s+as\s+/);
      const local = (localPart || '').trim();
      const exported = ((exportedPart || localPart) || '').trim();
      if (local && new RegExp(`^${IDENT}$`).test(local) && new RegExp(`^${IDENT}$`).test(exported)) {
        entries.push({ local, exported });
      }
    }
    events.push({ index: match.index, entries });
  }

  events.sort((a, b) => a.index - b.index);
  const seen = new Set();
  const collected = [];
  for (const event of events) {
    for (const entry of event.entries) {
      if (seen.has(entry.exported)) continue;
      seen.add(entry.exported);
      collected.push(entry);
    }
  }
  return collected;
}

/** Strips `export` keywords and removes `export { ... }` statements. */
function transformBody(source) {
  return source
    .replace(/^export\s*\{[^}]*\};?[ \t]*\r?\n?/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm, '');
}

/**
 * Line-start indexes that fall inside a template literal. Those lines must
 * not be re-indented, or the literal's contents would change.
 */
function templateLineStarts(source) {
  const starts = new Set();
  let mode = 'code'; // code | sq | dq | template | lineComment | blockComment
  const exprBraces = []; // brace depth of each ${ ... } expression
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] || '';
    if (i === 0 || source[i - 1] === '\n') {
      if (mode === 'template') starts.add(i);
    }
    if (mode === 'lineComment') {
      if (ch === '\n') mode = 'code';
    } else if (mode === 'blockComment') {
      if (ch === '*' && next === '/') { mode = 'code'; i += 1; }
    } else if (mode === 'sq' || mode === 'dq') {
      if (ch === '\\') i += 1;
      else if (ch === (mode === 'sq' ? "'" : '"') || ch === '\n') mode = 'code';
    } else if (mode === 'template') {
      if (ch === '\\') i += 1;
      else if (ch === '`') mode = 'code';
      else if (ch === '$' && next === '{') { exprBraces.push(1); mode = 'code'; i += 1; }
    } else if (ch === '/' && next === '/') {
      mode = 'lineComment'; i += 1;
    } else if (ch === '/' && next === '*') {
      mode = 'blockComment'; i += 1;
    } else if (ch === "'") {
      mode = 'sq';
    } else if (ch === '"') {
      mode = 'dq';
    } else if (ch === '`') {
      mode = 'template';
    } else if (exprBraces.length > 0 && ch === '{') {
      exprBraces[exprBraces.length - 1] += 1;
    } else if (exprBraces.length > 0 && ch === '}') {
      exprBraces[exprBraces.length - 1] -= 1;
      if (exprBraces[exprBraces.length - 1] === 0) {
        exprBraces.pop();
        mode = 'template';
      }
    }
  }
  return starts;
}

/** Indents every non-blank line by two spaces, except template contents. */
function indentBody(body) {
  const inTemplate = templateLineStarts(body);
  const lines = body.split('\n');
  let offset = 0;
  return lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    if (line.trim() === '' || inTemplate.has(start)) return line;
    return `  ${line}`;
  }).join('\n');
}

function generate(pair) {
  const srcPath = path.join(REPO_ROOT, pair.src);
  const source = fs.readFileSync(srcPath, 'utf8');

  const reason = skipReason(source);
  if (reason) return { skipped: reason };

  const entries = collectExports(source);
  if (entries.length === 0) return { skipped: 'no exports found' };

  const body = indentBody(transformBody(source)).replace(/\n*$/, '\n');
  const members = entries
    .map((entry) => (entry.local === entry.exported ? `    ${entry.exported},` : `    ${entry.exported}: ${entry.local},`))
    .join('\n');
  const extras = pair.extraAssignments
    ? `${pair.extraAssignments.split('\n').map((line) => (line ? `  ${line}` : line)).join('\n')}\n`
    : '';
  const relSrc = path.relative(REPO_ROOT, srcPath).split(path.sep).join('/');

  return {
    content:
      `// Generated by shared/scripts/gen-globals.mjs from ${relSrc} - do not edit by hand.\n` +
      '(() => {\n' +
      body +
      `  globalThis.${pair.global} = {\n${members}\n  };\n` +
      extras +
      '})();\n',
    names: entries.map((entry) => entry.exported),
  };
}

function main() {
  let failures = 0;
  for (const pair of PAIRS) {
    const result = generate(pair);
    if (result.skipped) {
      failures += 1;
      console.error(`✘ SKIP ${pair.src} -> ${pair.out}: ${result.skipped} (left untouched)`);
      continue;
    }
    const outPath = path.join(REPO_ROOT, pair.out);
    fs.writeFileSync(outPath, result.content);
    console.log(`✓ ${pair.out} (globalThis.${pair.global}: ${result.names.join(', ')})`);
  }
  if (failures > 0) {
    console.error(`gen-globals: ${failures} pair(s) skipped`);
    process.exitCode = 1;
  }
}

main();
