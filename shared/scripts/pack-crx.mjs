/**
 * Đóng gói zip thành CRX3 (định dạng Chromium), không cần thư viện ngoài.
 *
 * Bố cục: "Cr24" | version=3 (LE32) | độ dài header (LE32) | CrxFileHeader (protobuf) | zip.
 * Chữ ký RSA-SHA256 (PKCS#1 v1.5) trên "CRX3 SignedData\0" + LE32(len) + signed_header_data + zip.
 * ID extension = 16 byte đầu của sha256(public key DER), đổi 0-f thành a-p.
 * Cùng khoá thì cùng ID, nên mỗi extension một khoá riêng (chung khoá thì Chromium coi là một extension).
 * Giữ file khoá ngoài repo, đừng commit. CI nhận khoá qua secret BROWSEZ_CRX_KEY_<TÊN> (xem loadSigningKey).
 */

import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CRX_KEY_DIR = path.join(os.homedir(), '.config', 'browsez');

const CRX_MAGIC = Buffer.from('Cr24');
const CRX_VERSION = 3;
const SIGNED_DATA_CONTEXT = Buffer.from('CRX3 SignedData\0');

const varint = (value) => {
  const bytes = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
};

// Field kiểu bytes (wire type 2): tag = field << 3 | 2.
const bytesField = (field, payload) => Buffer.concat([varint((field << 3) | 2), varint(payload.length), payload]);

const le32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
};

export const crxIdFromPublicKey = (publicKeyDer) => {
  const hex = crypto.createHash('sha256').update(publicKeyDer).digest('hex').slice(0, 32);
  return [...hex].map((char) => String.fromCharCode(97 + parseInt(char, 16))).join('');
};

export const crxKeyEnvName = (name) => `BROWSEZ_CRX_KEY_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/**
 * Nạp khoá ký theo thứ tự: biến môi trường (CI, nội dung PEM) → file trong keyDir → tự tạo.
 * Chỉ tự tạo khi allowCreate; thiếu khoá mà không được tạo thì báo lỗi, vì khoá mới sẽ đổi ID extension.
 */
export async function loadSigningKey(
  name,
  { env = process.env, keyDir = env.BROWSEZ_CRX_KEY_DIR || DEFAULT_CRX_KEY_DIR, allowCreate = false } = {},
) {
  const envName = crxKeyEnvName(name);
  if (env[envName]?.trim()) {
    return { key: crypto.createPrivateKey(env[envName]), source: `biến ${envName}`, created: false };
  }
  const keyPath = path.join(keyDir, `${name}.pem`);
  if (existsSync(keyPath)) {
    return { key: crypto.createPrivateKey(await readFile(keyPath)), source: keyPath, created: false };
  }
  if (!allowCreate) {
    throw new Error(
      `Thiếu khoá ký của ${name}: đặt biến ${envName} (nội dung PEM) hoặc khôi phục ${keyPath}. ` +
        'Tạo khoá mới sẽ đổi ID extension nên script không tự tạo.',
    );
  }
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  await mkdir(path.dirname(keyPath), { recursive: true });
  await writeFile(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return { key: privateKey, source: keyPath, created: true };
}

export async function loadPinnedIds(file) {
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {};
}

/** ID đã ghim trong repo là hợp đồng với điện thoại: lệch ID nghĩa là bản mới không đè được bản cũ. */
export function assertPinnedId(name, extensionId, pins) {
  const pinned = pins[name];
  if (!pinned) {
    throw new Error(`${name}: chưa ghim ID ${extensionId}. Thêm vào platforms/mobile/crx-ids.json rồi build lại.`);
  }
  if (pinned !== extensionId) {
    throw new Error(
      `${name}: khoá ký cho ID ${extensionId}, nhưng repo ghim ${pinned}. ` +
        'Dùng đúng khoá cũ; nếu cố ý đổi ID thì sửa platforms/mobile/crx-ids.json (điện thoại sẽ coi là extension mới).',
    );
  }
}

export function buildCrx(zipBuffer, privateKey) {
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const crxIdBytes = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);
  const signedHeaderData = bytesField(1, crxIdBytes);

  const signature = crypto
    .createSign('sha256')
    .update(SIGNED_DATA_CONTEXT)
    .update(le32(signedHeaderData.length))
    .update(signedHeaderData)
    .update(zipBuffer)
    .sign(privateKey);

  const keyProof = Buffer.concat([bytesField(1, publicKeyDer), bytesField(2, signature)]);
  const header = Buffer.concat([bytesField(2, keyProof), bytesField(10000, signedHeaderData)]);

  return {
    crx: Buffer.concat([CRX_MAGIC, le32(CRX_VERSION), le32(header.length), header, zipBuffer]),
    extensionId: crxIdFromPublicKey(publicKeyDer),
  };
}

export async function packCrx({ zipPath, crxPath, privateKey }) {
  const { crx, extensionId } = buildCrx(await readFile(zipPath), privateKey);
  await writeFile(crxPath, crx);
  return { crxPath, byteSize: crx.length, extensionId };
}
