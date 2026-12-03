/**
 * Sahyadri BIP-39 Mnemonic & 64-Byte (512-Bit) Signatureless Secret Key Derivation.
 * Works natively in both Web Browsers (WebCrypto) and Node.js without external bundlers.
 */

import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { wordlist } from './wordlist.js';
import { bytesToHex } from '../address';

const BIP39_WORDLIST: readonly string[] = wordlist;

function getRandomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  throw new Error('Secure WebCrypto RNG unavailable');
}

/** Generate a BIP-39 mnemonic seed phrase (12 words = 128-bit, 24 words = 256-bit). */
export function generateMnemonic(strength: 128 | 160 | 192 | 224 | 256): string {
  const allowedStrengths = [128, 160, 192, 224, 256];
  if (!allowedStrengths.includes(strength)) {
    throw new Error(`Invalid entropy strength. Must be one of: ${allowedStrengths.join(', ')}`);
  }
  const entropy = getRandomBytes(strength / 8);
  return entropyToMnemonic(entropy);
}

export function entropyToMnemonic(entropy: Uint8Array): string {
  if (![16, 20, 24, 28, 32].includes(entropy.length)) {
    throw new Error('BIP39 entropy must be 16, 20, 24, 28 or 32 bytes');
  }
  const entropyBits = bytesToBinary(entropy);
  const checksumBits = entropy.length / 4;
  const hash = sha256(entropy);
  const hashBits = bytesToBinary(hash);
  const fullEntropyBits = entropyBits + hashBits.slice(0, checksumBits);

  const chunks: string[] = [];
  for (let i = 0; i < fullEntropyBits.length; i += 11) {
    const index = parseInt(fullEntropyBits.slice(i, i + 11), 2);
    chunks.push(BIP39_WORDLIST[index]);
  }
  return chunks.join(' ');
}

/** Validate a BIP-39 mnemonic phrase. */
export function validateMnemonic(mnemonic: string): boolean {
  try {
    const words = normalizeMnemonic(mnemonic).split(' ');
    if (![12, 15, 18, 21, 24].includes(words.length)) return false;

    let bits = '';
    for (const word of words) {
      const index = BIP39_WORDLIST.indexOf(word);
      if (index === -1) return false;
      bits += index.toString(2).padStart(11, '0');
    }

    const divider = bits.length / 33;
    const entropyBits = bits.slice(0, divider * 32);
    const checksumBits = bits.slice(divider * 32);

    const entropyBytes = binaryToBytes(entropyBits);
    const hash = sha256(entropyBytes);
    const hashBits = bytesToBinary(hash);
    return hashBits.slice(0, checksumBits.length) === checksumBits;
  } catch {
    return false;
  }
}

/**
 * Derive a 64-byte (512-bit) signatureless secret key `sk` directly from a BIP-39 mnemonic
 * using PBKDF2-HMAC-SHA256 (2048 iterations).
 */
/**
 * Standard BIP39 seed:
 * PBKDF2-HMAC-SHA512, 2048 iterations, 64-byte output.
 *
 * This is the chain-neutral master seed. It is not a CSM private key.
 */
export function mnemonicToSeed64(
  mnemonic: string,
  passphrase: string = '',
): Uint8Array {
  const normalizedMnemonic = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalizedMnemonic)) {
    throw new Error('Invalid BIP39 mnemonic or checksum');
  }

  if (typeof passphrase !== 'string') {
    throw new Error('BIP39 passphrase must be a string');
  }

  const normalizedPassphrase = passphrase.normalize('NFKD');
  const salt = ('mnemonic' + normalizedPassphrase).normalize('NFKD');

  return pbkdf2(sha512, normalizedMnemonic, salt, {
    c: 2048,
    dkLen: 64,
  });
}

/**
 * SAQAS v1 account-key derivation.
 *
 * This deliberately does NOT use BIP32, secp256k1 or an elliptic-curve
 * child key. The BIP39 seed is domain-separated using HKDF-SHA512.
 *
 * Freeze this exact label/encoding before mainnet and publish test vectors.
 */
export function deriveSaqasSecretKey64(
  bip39Seed: Uint8Array,
  accountIndex: number = 0,
): Uint8Array {
  if (!(bip39Seed instanceof Uint8Array) || bip39Seed.length !== 64) {
    throw new Error('BIP39 master seed must be exactly 64 bytes');
  }

  if (
    !Number.isInteger(accountIndex) ||
    accountIndex < 0 ||
    accountIndex > 0xffffffff
  ) {
    throw new Error('SAQAS account index must be a u32');
  }

  const encoder = new TextEncoder();
  const salt = encoder.encode('SAHYADRI/SAQAS/HKDF-SHA512/V1');
  const label = encoder.encode('SAHYADRI/SAQAS/ACCOUNT-KEY/V1');

  const info = new Uint8Array(label.length + 4);
  info.set(label);

  // Account index is encoded as unsigned 32-bit big-endian.
  new DataView(info.buffer).setUint32(label.length, accountIndex, false);

  return hkdf(sha512, bip39Seed, salt, info, 64);
}

/**
 * Derive the 64-byte SAQAS secret from a standard BIP39 mnemonic.
 * The optional passphrase is the BIP39 passphrase, not a Shamir password.
 */
export function mnemonicToSecretKey64(
  mnemonic: string,
  passphrase: string = '',
  accountIndex: number = 0,
): Uint8Array {
  const seed = mnemonicToSeed64(mnemonic, passphrase);

  try {
    return deriveSaqasSecretKey64(seed, accountIndex);
  } finally {
    seed.fill(0);
  }
}

/**
 * Recover the original BIP39 entropy from a valid 12/15/18/21/24-word phrase.
 * The returned bytes are the exact entropy from which the phrase was formed.
 */
export function mnemonicToEntropy(mnemonic: string): Uint8Array {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error('Invalid BIP39 mnemonic or checksum');
  }

  const words = normalized.split(' ');
  let bits = '';

  for (const word of words) {
    const index = BIP39_WORDLIST.indexOf(word);
    if (index < 0) throw new Error(`Unknown BIP39 word: ${word}`);
    bits += index.toString(2).padStart(11, '0');
  }

  const entropyBitLength = (bits.length * 32) / 33;

  if (!Number.isInteger(entropyBitLength) || entropyBitLength % 32 !== 0) {
    throw new Error('Invalid BIP39 entropy length');
  }

  return binaryToBytes(bits.slice(0, entropyBitLength));
}

// These names now have their standard BIP39 meaning.
export const mnemonicToSeed = mnemonicToSeed64;
export const mnemonicToSeedSync = mnemonicToSeed64;

export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.trim().toLowerCase().replace(/\s+/g, ' ').normalize('NFKD');
}

function bytesToBinary(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(2).padStart(8, '0'))
    .join('');
}

function binaryToBytes(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length / 8);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(binary.slice(i * 8, i * 8 + 8), 2);
  }
  return bytes;
}
