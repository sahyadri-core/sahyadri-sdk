import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { combine, split } from 'shamir-secret-sharing';

import {
  decodeSignaturelessAddress,
  hexToBytes,
  secretKeyToAddress,
} from '../address';
import {
  entropyToMnemonic,
  mnemonicToEntropy,
  mnemonicToSalherSecret32,
  validateMnemonic,
} from '../mnemonic';
import { sha3 } from '../sha3';

export type ShamirAddressPrefix = 'csm' | 'csmtest' | 'csmsim' | 'csmdev';

export interface CreateShamirBackupSharesOptions {
  /** Separate password protecting the exported shares, not the BIP39 passphrase. */
  backupPassphrase: string;
  /** Optional standard BIP39 passphrase. It is included inside the Shamir payload. */
  bip39Passphrase?: string;
  /** Existing CSM address. Required for wallet binding. */
  expectedAddress: string;
  threshold?: number;
  totalShares?: number;
}

export interface RecoveredShamirWallet {
  mnemonic: string;
  bip39Passphrase: string;
  secretKey: Uint8Array;
  address: string;
  rawAddressHex: string;
}

interface ParsedShare {
  header: Uint8Array;
  ciphertext: Uint8Array;
  index: number;
  threshold: number;
  totalShares: number;
  entropyLength: number;
  payloadLength: number;
  backupId: Uint8Array;
  salt: Uint8Array;
  nonce: Uint8Array;
  rawAddress: Uint8Array;
  commitment: Uint8Array;
}

const MAGIC = new Uint8Array([0x53, 0x41, 0x51, 0x42]); // SAQB
const VERSION = 2;
const PAYLOAD_VERSION = 1;
const TEXT_PREFIX = 'SAQB2.';

const HEADER_LENGTH = 140;
const TAG_LENGTH = 16;
const RAW_SECRET_SHARE_INDEX_LENGTH = 1;

const BACKUP_ID_LENGTH = 16;
const KDF_SALT_LENGTH = 16;
const NONCE_LENGTH = 24;
const ADDRESS_LENGTH = 32;
const COMMITMENT_LENGTH = 32;

const ARGON_MEMORY_KIB = 64 * 1024;
const ARGON_ITERATIONS = 3;
const ARGON_PARALLELISM = 4;
const ARGON_KEY_LENGTH = 32;

const MIN_ENTROPY_LENGTH = 16;
const MAX_ENTROPY_LENGTH = 32;
const MAX_BIP39_PASSPHRASE_BYTES = 256;
const MAX_PAYLOAD_LENGTH =
  4 + MAX_ENTROPY_LENGTH + MAX_BIP39_PASSPHRASE_BYTES;

const MAX_ENVELOPE_TEXT_LENGTH = 1024;

const BASE64URL =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function assertShareParameters(
  threshold: number,
  totalShares: number,
): void {
  if (
    !Number.isInteger(threshold) ||
    !Number.isInteger(totalShares) ||
    threshold < 2 ||
    totalShares < threshold ||
    totalShares > 255
  ) {
    throw new Error(
      'Shamir parameters must satisfy 2 <= threshold <= totalShares <= 255',
    );
  }
}

function randomBytes(length: number): Uint8Array {
  const cryptoProvider = globalThis.crypto;

  if (
    !cryptoProvider ||
    typeof cryptoProvider.getRandomValues !== 'function'
  ) {
    throw new Error('A cryptographically secure WebCrypto RNG is required');
  }

  return cryptoProvider.getRandomValues(new Uint8Array(length));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(length);

  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }

  return output;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;

  // Best-effort comparison in JavaScript. JS engines do not promise
  // strict constant-time execution.
  let difference = 0;

  for (let i = 0; i < a.length; i++) {
    difference |= a[i] ^ b[i];
  }

  return difference === 0;
}

function backupPasswordBytes(value: string): Uint8Array {
  if (typeof value !== 'string') {
    throw new Error('Backup passphrase must be a string');
  }

  const normalized = value.normalize('NFKC');
  const bytes = encoder.encode(normalized);

  if (
    Array.from(normalized).length < 16 ||
    bytes.length > 1024
  ) {
    bytes.fill(0);
    throw new Error(
      'Backup passphrase must contain at least 16 characters and at most 1024 UTF-8 bytes',
    );
  }

  return bytes;
}

function normalizeBip39Passphrase(value: string | undefined): Uint8Array {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error('BIP39 passphrase must be a string');
  }

  const normalized = (value ?? '').normalize('NFKD');
  const bytes = encoder.encode(normalized);

  if (bytes.length > MAX_BIP39_PASSPHRASE_BYTES) {
    bytes.fill(0);
    throw new Error('BIP39 passphrase exceeds 256 UTF-8 bytes');
  }

  return bytes;
}

async function deriveBackupMasterKey(
  passphrase: Uint8Array,
  salt: Uint8Array,
): Promise<Uint8Array> {
  return argon2idAsync(passphrase, salt, {
    t: ARGON_ITERATIONS,
    m: ARGON_MEMORY_KIB,
    p: ARGON_PARALLELISM,
    dkLen: ARGON_KEY_LENGTH,
  });
}

function deriveShareKey(
  masterKey: Uint8Array,
  backupId: Uint8Array,
  shareIndex: number,
): Uint8Array {
  const label = encoder.encode('SAHYADRI/SAQB2/SHARE-KEY/V1');
  const info = concatBytes(label, new Uint8Array([shareIndex]));

  return hkdf(
    sha256,
    masterKey,
    backupId,
    info,
    32,
  );
}

function createPayload(
  entropy: Uint8Array,
  bip39Passphrase: Uint8Array,
): Uint8Array {
  if (entropy.length !== 16 && entropy.length !== 32) {
    throw new Error('Only 12-word or 24-word BIP39 entropy is supported');
  }

  const payload = new Uint8Array(
    4 + entropy.length + bip39Passphrase.length,
  );

  payload[0] = PAYLOAD_VERSION;
  payload[1] = entropy.length;

  const view = new DataView(
    payload.buffer,
    payload.byteOffset,
    payload.byteLength,
  );

  view.setUint16(2, bip39Passphrase.length, false);
  payload.set(entropy, 4);
  payload.set(bip39Passphrase, 4 + entropy.length);

  return payload;
}

function payloadCommitment(payload: Uint8Array): Uint8Array {
  const domain = encoder.encode(
    'SAHYADRI/SAQB2/PAYLOAD-COMMITMENT/V1',
  );

  return sha3(concatBytes(domain, payload));
}

function buildHeader(args: {
  index: number;
  threshold: number;
  totalShares: number;
  entropyLength: number;
  payloadLength: number;
  backupId: Uint8Array;
  salt: Uint8Array;
  nonce: Uint8Array;
  rawAddress: Uint8Array;
  commitment: Uint8Array;
}): Uint8Array {
  const header = new Uint8Array(HEADER_LENGTH);

  header.set(MAGIC, 0);
  header[4] = VERSION;
  header[5] = args.index;
  header[6] = args.threshold;
  header[7] = args.totalShares;
  header[8] = args.entropyLength;

  const view = new DataView(
    header.buffer,
    header.byteOffset,
    header.byteLength,
  );

  view.setUint16(9, args.payloadLength, false);

  header.set(args.backupId, 11);
  header.set(args.salt, 27);
  header.set(args.nonce, 43);

  view.setUint32(67, ARGON_MEMORY_KIB, false);
  view.setUint32(71, ARGON_ITERATIONS, false);
  header[75] = ARGON_PARALLELISM;

  header.set(args.rawAddress, 76);
  header.set(args.commitment, 108);

  return header;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let result = '';

  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;

    result += BASE64URL[a >> 2];
    result += BASE64URL[((a & 3) << 4) | (b >> 4)];

    if (hasB) {
      result += BASE64URL[((b & 15) << 2) | (c >> 6)];
    }

    if (hasC) {
      result += BASE64URL[c & 63];
    }
  }

  return result;
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    throw new Error('Invalid SAQB2 base64url encoding');
  }

  const output: number[] = [];
  let accumulator = 0;
  let bits = 0;

  for (const character of value) {
    const digit = BASE64URL.indexOf(character);
    if (digit < 0) throw new Error('Invalid SAQB2 base64url character');

    accumulator = (accumulator << 6) | digit;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      output.push((accumulator >> bits) & 0xff);
      accumulator &= (1 << bits) - 1;
    }
  }

  if (accumulator !== 0) {
    throw new Error('Non-canonical SAQB2 base64url encoding');
  }

  return Uint8Array.from(output);
}

function parseShare(value: string): ParsedShare {
  if (
    typeof value !== 'string' ||
    !value.startsWith(TEXT_PREFIX) ||
    value.length > MAX_ENVELOPE_TEXT_LENGTH
  ) {
    throw new Error('Invalid or oversized SAQB2 share');
  }

  const envelope = decodeBase64Url(value.slice(TEXT_PREFIX.length));

  if (envelope.length < HEADER_LENGTH + TAG_LENGTH + 2) {
    throw new Error('SAQB2 envelope is truncated');
  }

  const header = envelope.slice(0, HEADER_LENGTH);

  for (let i = 0; i < MAGIC.length; i++) {
    if (header[i] !== MAGIC[i]) {
      throw new Error('Invalid SAQB2 magic');
    }
  }

  if (header[4] !== VERSION) {
    throw new Error(`Unsupported SAQB version ${header[4]}`);
  }

  const index = header[5];
  const threshold = header[6];
  const totalShares = header[7];
  const entropyLength = header[8];

  if (index === 0) {
    throw new Error('Invalid SAQB2 share index');
  }

  assertShareParameters(threshold, totalShares);

  if (index > 255 || totalShares > 255) {
    throw new Error('Invalid SAQB2 share coordinates');
  }

  if (entropyLength !== 16 && entropyLength !== 32) {
    throw new Error('SAQB2 only supports 12-word or 24-word BIP39 entropy');
  }

  const view = new DataView(
    header.buffer,
    header.byteOffset,
    header.byteLength,
  );

  const payloadLength = view.getUint16(9, false);

  if (
    payloadLength < 4 + entropyLength ||
    payloadLength > MAX_PAYLOAD_LENGTH
  ) {
    throw new Error('Invalid SAQB2 payload length');
  }

  const expectedLength =
    HEADER_LENGTH +
    payloadLength +
    RAW_SECRET_SHARE_INDEX_LENGTH +
    TAG_LENGTH;

  if (envelope.length !== expectedLength) {
    throw new Error('SAQB2 envelope length does not match its header');
  }

  // The version pins these costs. Do not accept attacker-selected KDF costs.
  if (
    view.getUint32(67, false) !== ARGON_MEMORY_KIB ||
    view.getUint32(71, false) !== ARGON_ITERATIONS ||
    header[75] !== ARGON_PARALLELISM
  ) {
    throw new Error('Unsupported SAQB2 Argon2id parameters');
  }

  return {
    header,
    ciphertext: envelope.slice(HEADER_LENGTH),
    index,
    threshold,
    totalShares,
    entropyLength,
    payloadLength,
    backupId: header.slice(11, 27),
    salt: header.slice(27, 43),
    nonce: header.slice(43, 67),
    rawAddress: header.slice(76, 108),
    commitment: header.slice(108, 140),
  };
}

function assertSameBackupSet(
  first: ParsedShare,
  other: ParsedShare,
): void {
  if (
    first.threshold !== other.threshold ||
    first.totalShares !== other.totalShares ||
    first.entropyLength !== other.entropyLength ||
    first.payloadLength !== other.payloadLength ||
    !equalBytes(first.backupId, other.backupId) ||
    !equalBytes(first.salt, other.salt) ||
    !equalBytes(first.rawAddress, other.rawAddress) ||
    !equalBytes(first.commitment, other.commitment)
  ) {
    throw new Error('Shares belong to different SAQB2 backup sets');
  }

  // Header bytes common to all shares must match. Index and nonce are per-share.
  const ranges: [number, number][] = [
    [0, 5],
    [6, 43],
    [67, HEADER_LENGTH],
  ];

  for (const [start, end] of ranges) {
    if (
      !equalBytes(
        first.header.slice(start, end),
        other.header.slice(start, end),
      )
    ) {
      throw new Error('SAQB2 backup metadata mismatch');
    }
  }
}

function getExpectedAddressInfo(expectedAddress: string): {
  prefix: ShamirAddressPrefix;
  rawAddress: Uint8Array;
} {
  if (typeof expectedAddress !== 'string' || expectedAddress.length > 128) {
    throw new Error('A valid expected CSM address is required');
  }

  const decoded = decodeSignaturelessAddress(expectedAddress);

  const allowed: ShamirAddressPrefix[] = [
    'csm',
    'csmtest',
    'csmsim',
    'csmdev',
  ];

  if (!allowed.includes(decoded.prefix as ShamirAddressPrefix)) {
    throw new Error('Unsupported Sahyadri address prefix');
  }

  if (decoded.rawAddress.length !== ADDRESS_LENGTH) {
    throw new Error('Expected CSM address must contain a 32-byte commitment');
  }

  return {
    prefix: decoded.prefix as ShamirAddressPrefix,
    rawAddress: decoded.rawAddress,
  };
}

/**
 * Create encrypted Shamir shares from original BIP39 entropy.
 *
 * SAQB2 backs up the original 12/24-word mnemonic entropy and its optional
 * BIP39 passphrase. It does not split the derived CSM key.
 */
export async function createShamirBackupShares(
  mnemonic: string,
  options: CreateShamirBackupSharesOptions,
): Promise<string[]> {
  if (typeof mnemonic !== 'string' || mnemonic.length > 512) {
    throw new Error('Invalid BIP39 mnemonic input');
  }

  const threshold = options.threshold ?? 3;
  const totalShares = options.totalShares ?? 5;

  assertShareParameters(threshold, totalShares);

  const canonicalMnemonic = entropyToMnemonic(mnemonicToEntropy(mnemonic));
  if (!validateMnemonic(canonicalMnemonic)) {
    throw new Error('Mnemonic failed BIP39 validation');
  }

  const expected = getExpectedAddressInfo(options.expectedAddress);
  const bip39Password = normalizeBip39Passphrase(options.bip39Passphrase);
  const backupPassword = backupPasswordBytes(options.backupPassphrase);

  const bip39Passphrase = decoder.decode(bip39Password);
  const entropy = mnemonicToEntropy(canonicalMnemonic);
  const secretKey = mnemonicToSalherSecret32(canonicalMnemonic, bip39Passphrase);

  let payload: Uint8Array | undefined;
  let masterKey: Uint8Array | undefined;
  let rawShares: Uint8Array[] = [];

  try {
    const derived = await secretKeyToAddress(secretKey, expected.prefix);

    if (
      derived.address !== options.expectedAddress.toLowerCase() ||
      !equalBytes(hexToBytes(derived.rawAddressHex), expected.rawAddress)
    ) {
      throw new Error('Mnemonic does not derive the expected CSM address');
    }

    payload = createPayload(entropy, bip39Password);

    if (payload.length > MAX_PAYLOAD_LENGTH) {
      throw new Error('SAQB2 backup payload is too large');
    }

    const backupId = randomBytes(BACKUP_ID_LENGTH);
    const salt = randomBytes(KDF_SALT_LENGTH);
    const commitment = payloadCommitment(payload);
    const rawAddress = expected.rawAddress.slice();

    // One Argon2id operation per backup set, not once per share.
    masterKey = await deriveBackupMasterKey(backupPassword, salt);

    rawShares = await split(payload, totalShares, threshold);

    if (rawShares.length !== totalShares) {
      throw new Error('Shamir returned an unexpected number of shares');
    }

    const result: string[] = [];
    const usedIndexes = new Set<number>();
    const usedNonces = new Set<string>();

    for (const rawShare of rawShares) {
      if (rawShare.length !== payload.length + 1) {
        throw new Error('Unexpected Shamir raw-share length');
      }

      const index = rawShare[payload.length];

      if (index === 0 || usedIndexes.has(index)) {
        throw new Error('Shamir generated an invalid or duplicate share index');
      }

      usedIndexes.add(index);

      const nonce = randomBytes(NONCE_LENGTH);
      const nonceHex = Array.from(nonce)
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');

      if (usedNonces.has(nonceHex)) {
        throw new Error('Duplicate XChaCha nonce generated');
      }
      usedNonces.add(nonceHex);

      const header = buildHeader({
        index,
        threshold,
        totalShares,
        entropyLength: entropy.length,
        payloadLength: payload.length,
        backupId,
        salt,
        nonce,
        rawAddress,
        commitment,
      });

      const shareKey = deriveShareKey(masterKey, backupId, index);

      try {
        const ciphertext = xchacha20poly1305(
          shareKey,
          nonce,
          header,
        ).encrypt(rawShare);

        const envelope = concatBytes(header, ciphertext);

        try {
          result.push(TEXT_PREFIX + encodeBase64Url(envelope));
        } finally {
          envelope.fill(0);
          ciphertext.fill(0);
        }
      } finally {
        shareKey.fill(0);
      }

      nonce.fill(0);
      header.fill(0);
    }

    return result;
  } finally {
    entropy.fill(0);
    secretKey.fill(0);
    bip39Password.fill(0);
    backupPassword.fill(0);

    payload?.fill(0);
    masterKey?.fill(0);

    for (const share of rawShares) {
      share.fill(0);
    }
  }
}

/**
 * Restore the original mnemonic and SALHER master secret from exactly threshold shares.
 *
 * expectedAddress must be obtained independently from the wallet owner.
 * A self-asserted address inside the shares is never trusted by itself.
 */
export async function restoreShamirBackupShares(
  shares: readonly string[],
  backupPassphrase: string,
  expectedAddress: string,
): Promise<RecoveredShamirWallet> {
  if (!Array.isArray(shares) || shares.length < 2 || shares.length > 255) {
    throw new Error('Invalid SAQB2 share collection');
  }

  const parsed = shares.map(parseShare);
  const first = parsed[0];

  if (shares.length !== first.threshold) {
    throw new Error(
      `Provide exactly ${first.threshold} shares for this SAQB2 backup`,
    );
  }

  const expected = getExpectedAddressInfo(expectedAddress);

  if (!equalBytes(first.rawAddress, expected.rawAddress)) {
    throw new Error('Shares are not bound to the expected CSM address');
  }

  const indexes = new Set<number>();
  const nonces = new Set<string>();

  for (const item of parsed) {
    assertSameBackupSet(first, item);

    if (indexes.has(item.index)) {
      throw new Error('Duplicate Shamir share index');
    }
    indexes.add(item.index);

    const nonceHex = Array.from(item.nonce)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');

    if (nonces.has(nonceHex)) {
      throw new Error('Duplicate XChaCha nonce in supplied shares');
    }
    nonces.add(nonceHex);
  }

  const backupPassword = backupPasswordBytes(backupPassphrase);
  let masterKey: Uint8Array | undefined;
  const decryptedShares: Uint8Array[] = [];
  let recoveredPayload: Uint8Array | undefined;
  let recoveredSecretKey: Uint8Array | undefined;

  try {
    masterKey = await deriveBackupMasterKey(
      backupPassword,
      first.salt,
    );

    for (const item of parsed) {
      const shareKey = deriveShareKey(
        masterKey,
        first.backupId,
        item.index,
      );

      try {
        let plaintext: Uint8Array;

        try {
          plaintext = xchacha20poly1305(
            shareKey,
            item.nonce,
            item.header,
          ).decrypt(item.ciphertext);
        } catch {
          throw new Error(
            'Unable to authenticate SAQB2 share: wrong backup passphrase or corrupted share',
          );
        }

        if (
          plaintext.length !== first.payloadLength + 1 ||
          plaintext[first.payloadLength] !== item.index
        ) {
          plaintext.fill(0);
          throw new Error('Decrypted SAQB2 share has invalid structure');
        }

        decryptedShares.push(plaintext);
      } finally {
        shareKey.fill(0);
      }
    }

    recoveredPayload = await combine(decryptedShares);

    if (recoveredPayload.length !== first.payloadLength) {
      throw new Error('Reconstructed SAQB2 payload has an invalid length');
    }

    const actualCommitment = payloadCommitment(recoveredPayload);

    if (!equalBytes(actualCommitment, first.commitment)) {
      throw new Error('SAQB2 reconstruction integrity check failed');
    }

    if (
      recoveredPayload[0] !== PAYLOAD_VERSION ||
      recoveredPayload[1] !== first.entropyLength
    ) {
      throw new Error('Unsupported or inconsistent SAQB2 payload');
    }

    const payloadView = new DataView(
      recoveredPayload.buffer,
      recoveredPayload.byteOffset,
      recoveredPayload.byteLength,
    );

    const passphraseLength = payloadView.getUint16(2, false);
    const expectedPayloadLength =
      4 + first.entropyLength + passphraseLength;

    if (
      passphraseLength > MAX_BIP39_PASSPHRASE_BYTES ||
      expectedPayloadLength !== recoveredPayload.length
    ) {
      throw new Error('Invalid recovered BIP39 passphrase length');
    }

    const entropy = recoveredPayload.slice(
      4,
      4 + first.entropyLength,
    );

    const passphraseBytes = recoveredPayload.slice(
      4 + first.entropyLength,
    );

    let mnemonic: string;
    let bip39Passphrase: string;

    try {
      mnemonic = entropyToMnemonic(entropy);

      if (!validateMnemonic(mnemonic)) {
        throw new Error('Recovered BIP39 mnemonic checksum is invalid');
      }

      bip39Passphrase = decoder.decode(passphraseBytes);

      if (bip39Passphrase.normalize('NFKD') !== bip39Passphrase) {
        throw new Error('Recovered BIP39 passphrase is not NFKD-normalized');
      }
    } finally {
      entropy.fill(0);
      passphraseBytes.fill(0);
    }

    recoveredSecretKey = mnemonicToSalherSecret32(
      mnemonic,
      bip39Passphrase,
    );

    const derived = await secretKeyToAddress(
      recoveredSecretKey,
      expected.prefix,
    );

    const derivedRawAddress = hexToBytes(derived.rawAddressHex);

    if (
      derived.address !== expectedAddress.toLowerCase() ||
      !equalBytes(derivedRawAddress, expected.rawAddress) ||
      !equalBytes(derivedRawAddress, first.rawAddress)
    ) {
      throw new Error(
        'Recovered mnemonic does not derive the independently supplied CSM address',
      );
    }

    const result: RecoveredShamirWallet = {
      mnemonic,
      bip39Passphrase,
      secretKey: recoveredSecretKey,
      address: derived.address,
      rawAddressHex: derived.rawAddressHex,
    };

    // Ownership of this key buffer transfers to the caller.
    recoveredSecretKey = undefined;

    return result;
  } finally {
    backupPassword.fill(0);
    masterKey?.fill(0);
    recoveredPayload?.fill(0);
    recoveredSecretKey?.fill(0);

    for (const share of decryptedShares) {
      share.fill(0);
    }
  }
}
