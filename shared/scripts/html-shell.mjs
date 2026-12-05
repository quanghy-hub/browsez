/**
 * Build-time HTML shell expansion.
 *
 * Some pages exist twice with a handful of differences (the session popup and
 * its pacs fork). The markup lives once in shared/popup-kit/, and an app page
 * that starts with a marker is replaced at build time:
 *
 *   <!--@shell src/shared/popup-kit/sync-popup.html switchBackup=1 viewport="width=device-width, initial-scale=1"-->
 *
 * The shell keeps named regions:
 *   <!--@if switchBackup-->...<!--/@if-->   kept only when the marker sets the key
 *   {{VIEWPORT}}                            replaced with the marker value (or "")
 *
 * A marker left unexpanded is a build error on purpose: a popup with literal
 * `<!--@if` comments in it is a silent layout bug, not a page.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const MARKER = /^<!--@shell\s+(\S+)((?:\s+[\w-]+(?:=(?:"[^"]*"|'[^']*'|\S+))?)*)\s*-->\s*$/;
const ATTR = /([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g;
const IF_BLOCK = /<!--@if\s+([\w-]+)\s*-->([\s\S]*?)<!--\/@if-->/g;

/**
 * @param {string} source  file contents
 * @returns {{ base: string, attrs: Record<string, string> } | null}
 */
export const parseShellMarker = (source) => {
    const match = source.trim().match(MARKER);
    if (!match) return null;
    const attrs = {};
    for (const entry of match[2].matchAll(ATTR)) {
        attrs[entry[1].toLowerCase()] = entry[2] ?? entry[3] ?? entry[4] ?? '';
    }
    return { base: match[1], attrs };
};

/**
 * @param {string} shell   shell file contents
 * @param {Record<string, string>} attrs  marker attributes
 * @returns {string}
 */
export const renderShell = (shell, attrs) => {
    const withBlocks = shell.replace(IF_BLOCK, (_, key, body) => (
        Object.hasOwn(attrs, key.toLowerCase()) ? body : ''
    ));
    return withBlocks.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key) => attrs[key.toLowerCase()] ?? '');
};

/**
 * Expand every marked page under a built app directory, in place.
 *
 * @param {string} appRoot  app folder inside dist (the marker's base resolves from here)
 * @returns {number} number of pages expanded
 */
export const expandShells = (appRoot) => {
    let expanded = 0;
    for (const entry of readdirSync(appRoot, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
        const pagePath = path.join(entry.parentPath, entry.name);
        const source = readFileSync(pagePath, 'utf8');
        const marker = parseShellMarker(source);
        if (!marker) continue;

        const shellPath = path.resolve(appRoot, marker.base);
        if (!existsSync(shellPath)) {
            throw new Error(`${path.relative(appRoot, pagePath)}: shell ${marker.base} not found in the built app (is it in KIT_TARGETS?)`);
        }
        const rendered = renderShell(readFileSync(shellPath, 'utf8'), marker.attrs);
        if (/<!--@(?:if|shell)\b/.test(rendered)) {
            throw new Error(`${path.relative(appRoot, pagePath)}: unexpanded shell marker left in the output`);
        }
        writeFileSync(pagePath, rendered);
        expanded += 1;
    }
    return expanded;
};
