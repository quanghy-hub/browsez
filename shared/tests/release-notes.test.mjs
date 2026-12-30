import assert from 'node:assert/strict';
import test from 'node:test';
import { renderReleaseNotes, renderReleaseTitle } from '../scripts/release-notes.mjs';

const release = {
  commit: 'd1d2d4c4f820c3639d2a1e45fb58f66c2dd416f8',
  builtAt: '2026-12-30T07:52:45.000Z',
  extensions: [
    {
      name: 'mobile-gesture',
      version: '1.6.0',
      extensionId: 'a'.repeat(32),
      zip: { file: 'mobile-gesture.zip', sha256: 'b'.repeat(64) },
      crx: { file: 'mobile-gesture.crx', sha256: 'c'.repeat(64) },
    },
  ],
};

test('renderReleaseTitle: hiển thị version từng app cho cả rolling và tagged release', () => {
  assert.equal(renderReleaseTitle({ release, tag: 'mobile-latest' }), 'Browsez Mobile (gesture 1.6.0)');
  assert.equal(renderReleaseTitle({ release, tag: 'mobile-v1.6.0' }), 'Browsez Mobile mobile-v1.6.0 (gesture 1.6.0)');
});

test('renderReleaseNotes: bảng có phiên bản, ID, link tải theo tag, thời điểm build, mục cập nhật và SHA-256', () => {
  const notes = renderReleaseNotes({ release, repo: 'owner/repo', tag: 'mobile-v1.4.0', changed: 'gesture 1.6.0' });
  assert.match(notes, /\| \*\*Gesture\*\* .* \| 1\.6\.0 \| `a{32}` \|/);
  assert.match(notes, /https:\/\/github\.com\/owner\/repo\/releases\/download\/mobile-v1\.4\.0\/mobile-gesture\.crx/);
  assert.match(notes, /commit\/d1d2d4c4f820c3639d2a1e45fb58f66c2dd416f8/);
  assert.match(notes, /2026-12-30 07:52:45 UTC/);
  assert.match(notes, /Cập nhật trong bản này: \*\*gesture 1\.6\.0\*\*/);
  assert.match(notes, /c{64}  mobile-gesture\.crx/);
});

test('renderReleaseNotes: không có commit thì bỏ dòng build từ commit', () => {
  const notes = renderReleaseNotes({ release: { ...release, commit: null }, repo: 'o/r', tag: 't' });
  assert.doesNotMatch(notes, /Build từ commit/);
});
