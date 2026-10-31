#!/usr/bin/env node
/**
 * Sinh ghi chú release cho bản mobile từ dist-mobile/release.json (phiên bản, ID, checksum lấy từ chính CRX vừa build).
 *
 * Usage: node shared/scripts/release-notes.mjs --release dist-mobile/release.json --repo owner/name --tag TAG [--out file]
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const LABELS = {
  'mobile-gesture': ['Gesture', 'cử chỉ chạm, vuốt cạnh màn hình'],
  'mobile-homepage': ['Homepage', 'trang tab mới, nhóm lối tắt'],
  'mobile-session': ['Session', 'đa tài khoản, âm lượng tab'],
};

export function renderReleaseNotes({ release, repo, tag }) {
  const base = `https://github.com/${repo}/releases/download/${tag}`;
  const rows = release.extensions.map((ext) => {
    const [label, about] = LABELS[ext.name] ?? [ext.name, ''];
    return [
      `| **${label}** ${about ? `(${about})` : ''}`,
      ext.version,
      `\`${ext.extensionId}\``,
      `[crx](${base}/${ext.crx.file}) · [zip](${base}/${ext.zip.file})`,
    ].join(' | ') + ' |';
  });
  const commit = release.commit
    ? `Build từ commit [\`${release.commit.slice(0, 7)}\`](https://github.com/${repo}/commit/${release.commit}).`
    : '';

  return [
    '## 📱 Browsez Extensions cho Android (Quetta, Kiwi, Lemur)',
    '',
    commit,
    '',
    '| Extension | Phiên bản | ID | Tải về |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '`SHA256SUMS.txt` chứa mã băm của mọi file zip và crx; `release.json` chứa cùng thông tin ở dạng máy đọc được.',
    '',
    '### Cài đặt và cập nhật',
    '',
    '- Repo private: mở trang này bằng trình duyệt đã đăng nhập GitHub rồi bấm tải file `.crx`.',
    '- **Cài lần đầu:** mở file `.crx` bằng Quetta / Kiwi / Lemur, hoặc `Extensions` → Developer Mode → `+ (from .zip/.crx/.user.js)`.',
    '- **Cập nhật:** tải `.crx` mới và cài đè. ID cố định nên trình duyệt hiểu là cùng extension; cột *Phiên bản* phải cao hơn bản đang cài.',
    '- ID trong bảng phải khớp ID đã cài. Nếu khác, trình duyệt sẽ cài thành extension thứ hai thay vì cập nhật.',
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values } = parseArgs({
    options: {
      release: { type: 'string' },
      repo: { type: 'string' },
      tag: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!values.release || !values.repo || !values.tag) {
    console.error('Cần --release, --repo và --tag');
    process.exit(1);
  }
  const release = JSON.parse(await readFile(values.release, 'utf8'));
  const notes = renderReleaseNotes({ release, repo: values.repo, tag: values.tag });
  if (values.out) await writeFile(values.out, notes, 'utf8');
  else process.stdout.write(notes);
}
