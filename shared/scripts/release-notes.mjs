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

const shortNameOf = (name) => String(name ?? '').replace(/^mobile-/, '');

export function renderReleaseTitle({ release, tag }) {
  const versions = (release?.extensions ?? [])
    .map((ext) => `${shortNameOf(ext.name)} ${ext.version}`)
    .join(' · ');
  const prefix = tag === 'mobile-latest' ? 'Browsez Mobile' : `Browsez Mobile ${tag}`;
  return versions ? `${prefix} (${versions})` : prefix;
}

export function renderReleaseNotes({ release, repo, tag, changed = '' }) {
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
  const builtDate = release.builtAt ? ` · ${String(release.builtAt).replace('T', ' ').replace(/\.\d+Z$/, ' UTC').replace(/Z$/, ' UTC')}` : '';
  const commit = release.commit
    ? `Build từ commit [\`${release.commit.slice(0, 7)}\`](https://github.com/${repo}/commit/${release.commit})${builtDate}.`
    : '';
  const changedList = String(changed ?? '').trim();
  const changedLine = changedList ? `Cập nhật trong bản này: **${changedList}**.` : '';
  const checksumLines = release.extensions
    .filter((ext) => ext.crx?.sha256)
    .map((ext) => `${ext.crx.sha256}  ${ext.crx.file}`);

  return [
    '## 📱 Browsez Extensions cho Android (Quetta, Kiwi, Lemur)',
    '',
    ...(commit ? [commit] : []),
    ...(changedLine ? [changedLine] : []),
    '',
    '| Extension | Phiên bản | ID | Tải về |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '`SHA256SUMS.txt` chứa mã băm của mọi file zip và crx; `release.json` chứa cùng thông tin ở dạng máy đọc được.',
    ...(checksumLines.length
      ? [
          '',
          '<details><summary>SHA-256 (.crx)</summary>',
          '',
          '```text',
          ...checksumLines,
          '```',
          '',
          '</details>',
        ]
      : []),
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
      changed: { type: 'string' },
      out: { type: 'string' },
      'title-out': { type: 'string' },
    },
  });
  if (!values.release || !values.repo || !values.tag) {
    console.error('Cần --release, --repo và --tag');
    process.exit(1);
  }
  const release = JSON.parse(await readFile(values.release, 'utf8'));
  const notes = renderReleaseNotes({ release, repo: values.repo, tag: values.tag, changed: values.changed });
  const title = renderReleaseTitle({ release, tag: values.tag });
  if (values['title-out']) await writeFile(values['title-out'], `${title}\n`, 'utf8');
  if (values.out) await writeFile(values.out, notes, 'utf8');
  else process.stdout.write(notes);
}
