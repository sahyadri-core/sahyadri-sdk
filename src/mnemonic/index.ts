/**
 * Sahyadri BIP-39 Mnemonic & 64-Byte (512-Bit) Signatureless Secret Key Derivation.
 * Works natively in both Web Browsers (WebCrypto) and Node.js without external bundlers.
 */

import { sha256 } from '@noble/hashes/sha2.js';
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
export function generateMnemonic(strength: 128 | 160 | 192 | 224 | 256 = 128): string {
  const allowedStrengths = [128, 160, 192, 224, 256];
  if (!allowedStrengths.includes(strength)) {
    throw new Error(`Invalid entropy strength. Must be one of: ${allowedStrengths.join(', ')}`);
  }
  const entropy = getRandomBytes(strength / 8);
  return entropyToMnemonic(entropy);
}

function entropyToMnemonic(entropy: Uint8Array): string {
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
export function mnemonicToSecretKey64(mnemonic: string, password: string = ''): Uint8Array {
  const normalizedMnemonic = normalizeMnemonic(mnemonic);
  const salt = ('mnemonic' + password).normalize('NFKD');
  return pbkdf2(sha256, normalizedMnemonic, salt, { c: 2048, dkLen: 64 });
}

export function mnemonicToSecretKeyHex(mnemonic: string, password: string = ''): string {
  return bytesToHex(mnemonicToSecretKey64(mnemonic, password));
}

export const mnemonicToSeed = mnemonicToSecretKey64;
export const mnemonicToSeedSync = mnemonicToSecretKey64;

function normalizeMnemonic(mnemonic: string): string {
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
