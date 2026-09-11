/**
 * WebCrypto E2EE Encryption Engine (AES-GCM-256 + PBKDF2)
 * Zero-dependency, compatible with Chrome MV3 Service Worker, Content Scripts, and Node.js.
 */

const PBKDF2_ITERATIONS = 100000;
const KEY_LENGTH = 256;
const IV_LENGTH = 12; // 96 bits for AES-GCM
const SALT_LENGTH = 16;

function getSubtle() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto subtle is not available in current environment');
  }
  return subtle;
}

function bufferToHex(buf) {
  const bytes = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBuffer(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes.buffer;
}

/**
 * Derives an AES-GCM CryptoKey from a user passphrase and salt.
 *
 * @param {string} passphrase
 * @param {ArrayBuffer|Uint8Array} salt
 * @returns {Promise<CryptoKey>}
 */
async function deriveKey(passphrase, salt) {
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const rawKey = await subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    rawKey,
    { name: 'AES-GCM', length: KEY_LENGTH },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts arbitrary JSON-serializable data with a user passphrase.
 *
 * @param {any} data
 * @param {string} passphrase
 * @returns {Promise<{ version: 2, salt: string, iv: string, ciphertext: string }>}
 */
export async function encryptData(data, passphrase) {
  if (!passphrase) {
    throw new Error('Passphrase is required for encryption');
  }

  const subtle = getSubtle();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const key = await deriveKey(passphrase, salt);

  const enc = new TextEncoder();
  const encoded = enc.encode(JSON.stringify(data));

  const cipherBuffer = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    key,
    encoded
  );

  return {
    version: 2,
    salt: bufferToHex(salt),
    iv: bufferToHex(iv),
    ciphertext: bufferToHex(cipherBuffer),
  };
}

/**
 * Decrypts an encrypted payload envelope using the passphrase.
 *
 * @param {{ version: number, salt: string, iv: string, ciphertext: string }} envelope
 * @param {string} passphrase
 * @returns {Promise<any>}
 */
export async function decryptData(envelope, passphrase) {
  if (!envelope || envelope.version !== 2) {
    throw new Error('Unsupported or corrupted encryption envelope');
  }
  if (!passphrase) {
    throw new Error('Passphrase is required for decryption');
  }

  const subtle = getSubtle();
  const salt = hexToBuffer(envelope.salt);
  const iv = hexToBuffer(envelope.iv);
  const ciphertext = hexToBuffer(envelope.ciphertext);

  const key = await deriveKey(passphrase, salt);

  try {
    const decryptedBuffer = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
      },
      key,
      ciphertext
    );

    const dec = new TextDecoder();
    return JSON.parse(dec.decode(decryptedBuffer));
  } catch (err) {
    throw new Error('Decryption failed: incorrect passphrase or corrupted data');
  }
}
