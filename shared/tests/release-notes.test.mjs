import assert from 'node:assert/strict';
import test from 'node:test';
import { renderReleaseNotes } from '../scripts/release-notes.mjs';

const release = {
  commit: 'd1d2d4c4f820c3639d2a1e45fb58f66c2dd416f8',
  extensions: [
    {
      name: 'mobile-gesture',
      version: '1.6.0',
      extensionId: 'a'.repeat(32),
      zip: { file: 'mobile-gesture.zip' },
      crx: { file: 'mobile-gesture.crx' },
    },
  ],
};

test('renderReleaseNotes: bảng có phiên bản, ID và link tải theo tag', () => {
  const notes = renderReleaseNotes({ release, repo: 'owner/repo', tag: 'mobile-v1.4.0' });
  assert.match(notes, /\| \*\*Gesture\*\* .* \| 1\.6\.0 \| `a{32}` \|/);
  assert.match(notes, /https:\/\/github\.com\/owner\/repo\/releases\/download\/mobile-v1\.4\.0\/mobile-gesture\.crx/);
  assert.match(notes, /commit\/d1d2d4c4f820c3639d2a1e45fb58f66c2dd416f8/);
});

test('renderReleaseNotes: không có commit thì bỏ dòng build từ commit', () => {
  const notes = renderReleaseNotes({ release: { ...release, commit: null }, repo: 'o/r', tag: 't' });
  assert.doesNotMatch(notes, /Build từ commit/);
});
