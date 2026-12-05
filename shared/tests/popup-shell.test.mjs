import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShellMarker, renderShell } from '../scripts/html-shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('shell marker: base path and attributes are parsed, keys are case-insensitive', () => {
    const marker = '<!--@shell src/shared/popup-kit/sync-popup.html switchBackup=1 viewport="width=device-width, initial-scale=1"\n-->';
    const parsed = parseShellMarker(marker);
    assert.equal(parsed.base, 'src/shared/popup-kit/sync-popup.html');
    assert.equal(parsed.attrs.switchbackup, '1');
    assert.equal(parsed.attrs.viewport, 'width=device-width, initial-scale=1');
});

test('shell marker: marking keys with no value still counts as set', () => {
    const parsed = parseShellMarker('<!--@shell x.html restoreAB-->');
    assert.deepEqual(parsed.attrs, { restoreab: '' });
});

test('renderShell keeps a block only when its key is set', () => {
    const shell = 'a<!--@if one-->ONE<!--/@if-->b<!--@if two-->TWO<!--/@if-->c';
    assert.equal(renderShell(shell, { one: '1' }), 'aONEbc');
    assert.equal(renderShell(shell, {}), 'abc');
});

test('renderShell replaces vars from the marker and leaves unknown ones empty', () => {
    assert.equal(renderShell('<meta content="{{VIEWPORT}}" data-x="{{MISSING}}">', { viewport: 'w=1' }), '<meta content="w=1" data-x="">');
});

test('the popup shell has exactly one of each region the app pages rely on', () => {
    const shell = readFileSync(path.join(ROOT, 'shared', 'popup-kit', 'sync-popup.html'), 'utf8');
    for (const key of ['platformFlags', 'switchBackup', 'restoreAB']) {
        assert.equal(shell.split(`<!--@if ${key}-->`).length - 1, 1, `${key} block is defined once`);
    }
    assert.equal(shell.split('{{VIEWPORT}}').length - 1, 1);
    assert.equal(shell.split('{{MACOS_CHECKED}}').length - 1, 1);
});

test('session and pacs pages are markers into that one shell', () => {
    for (const app of ['session', 'pacs']) {
        const page = readFileSync(path.join(ROOT, 'shared', 'apps', app, 'src', 'popup.html'), 'utf8');
        const marker = parseShellMarker(page);
        assert.ok(marker, `${app} popup.html is a shell marker`);
        assert.equal(marker.base, 'src/shared/popup-kit/sync-popup.html');
    }
});
