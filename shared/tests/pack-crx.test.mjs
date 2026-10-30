import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { buildCrx, crxIdFromPublicKey } from '../scripts/pack-crx.mjs';

const readVarint = (buffer, offset) => {
  let value = 0;
  let shift = 0;
  let position = offset;
  for (;;) {
    const byte = buffer[position++];
    value += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return { value, next: position };
    shift += 7;
  }
};

// Đọc các field bytes của một message protobuf: trả về mảng { field, data }.
const readFields = (buffer) => {
  const fields = [];
  let offset = 0;
  while (offset < buffer.length) {
    const tag = readVarint(buffer, offset);
    const length = readVarint(buffer, tag.next);
    fields.push({
      field: tag.value >> 3,
      wire: tag.value & 7,
      data: buffer.subarray(length.next, length.next + length.value),
    });
    offset = length.next + length.value;
  }
  return fields;
};

test('buildCrx: CRX3 header, chữ ký RSA-SHA256 và ID extension hợp lệ', () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const zip = Buffer.from('PK-fake-zip-payload'.repeat(50));
  const { crx, extensionId } = buildCrx(zip, privateKey);

  assert.equal(crx.toString('latin1', 0, 4), 'Cr24');
  assert.equal(crx.readUInt32LE(4), 3);
  const headerLength = crx.readUInt32LE(8);
  const header = crx.subarray(12, 12 + headerLength);
  assert.ok(crx.subarray(12 + headerLength).equals(zip), 'zip nằm nguyên vẹn sau header');

  const fields = readFields(header);
  const signedHeaderData = fields.find((item) => item.field === 10000).data;
  const proof = readFields(fields.find((item) => item.field === 2).data);
  const publicKeyDer = proof.find((item) => item.field === 1).data;
  const signature = proof.find((item) => item.field === 2).data;

  const lengthPrefix = Buffer.alloc(4);
  lengthPrefix.writeUInt32LE(signedHeaderData.length);
  const verified = crypto
    .createVerify('sha256')
    .update(Buffer.from('CRX3 SignedData\0'))
    .update(lengthPrefix)
    .update(signedHeaderData)
    .update(zip)
    .verify(
      crypto.createPublicKey({
        key: publicKeyDer,
        format: 'der',
        type: 'spki',
      }),
      signature,
    );
  assert.equal(verified, true);

  const crxId = readFields(signedHeaderData).find((item) => item.field === 1).data;
  assert.equal(crxId.length, 16);
  assert.ok(crxId.equals(crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16)));
  assert.match(extensionId, /^[a-p]{32}$/);
  assert.equal(extensionId, crxIdFromPublicKey(publicKeyDer));
});

test('buildCrx: cùng khoá thì cùng ID dù nội dung zip khác', () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const first = buildCrx(Buffer.from('one'), privateKey);
  const second = buildCrx(Buffer.from('two'), privateKey);
  assert.equal(first.extensionId, second.extensionId);
  assert.ok(!first.crx.equals(second.crx));
});
