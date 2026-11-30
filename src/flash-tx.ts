/**
 * Sahyadri Pure Signatureless Flash Transaction (`FLASH_STARK`) builder.
 *
 * Matches `consensus/core/src/tx.rs` (`StarkFlashTransaction`) byte-for-byte:
 * - Zero public keys
 * - Zero Dilithium / asymmetric signatures
 * - Authorized by a client-generated Plonky3 STARK proof over the 64-byte secret key `sk`
 */

import { sha3_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, decodeSignaturelessAddress, hexToBytes } from './address';
import { proveSignaturelessAuth } from './verify';

export const FLASH_VERSION = 0;
export const FLASH_MAGIC: Uint8Array = new TextEncoder().encode('FLASH_STARK');
const STARK_FLASH_ID_DOMAIN = 'SAHYADRI_SFT_STARK_ID_V1';
const STARK_FLASH_CHALLENGE_DOMAIN = 'SAHYADRI_SFT_STARK_V1';
const NETWORK_PREFIX = 'sahyadri';

/** Safety margin (in DAA blocks) added to current DAA score for expiry. */
export const FLASH_EXPIRY_BUFFER: bigint = 90n;

function u16LE(n: number): Uint8Array {
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, n, true);
  return buf;
}

function u32LE(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, n, true);
  return buf;
}

function u64LE(n: bigint | number): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, BigInt(n), true);
  return buf;
}

function concat(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

/** Generate a cryptographically secure 16-byte random salt. */
export function randomFlashSalt(): Uint8Array {
  const salt = new Uint8Array(16);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(salt);
  } else {
    throw new Error('Secure RNG unavailable — crypto.getRandomValues required');
  }
  return salt;
}

export interface StarkFlashTxFields {
  version: number;
  senderAddr: Uint8Array;    // 32 bytes
  recipientAddr: Uint8Array; // 32 bytes
  amount: bigint;
  fee: bigint;
  expiryDaaScore: bigint;
  salt: Uint8Array;          // 16 bytes
}

/** Deterministic unique `flash_id` matching `StarkFlashTransaction::flash_id()`. */
export function computeFlashId(fields: StarkFlashTxFields): Uint8Array {
  return sha3_256(
    concat(
      new TextEncoder().encode(STARK_FLASH_ID_DOMAIN),
      u16LE(fields.version),
      fields.senderAddr,
      fields.recipientAddr,
      u64LE(fields.amount),
      u64LE(fields.fee),
      u64LE(fields.expiryDaaScore),
      fields.salt,
    ),
  );
}

/** 32-byte STARK challenge hash matching `StarkFlashTransaction::tx_hash(b"sahyadri")`. */
export function computeFlashSighash(fields: StarkFlashTxFields): Uint8Array {
  return sha3_256(
    concat(
      new TextEncoder().encode(STARK_FLASH_CHALLENGE_DOMAIN),
      new TextEncoder().encode(NETWORK_PREFIX),
      u16LE(fields.version),
      fields.senderAddr,
      fields.recipientAddr,
      u64LE(fields.amount),
      u64LE(fields.fee),
      u64LE(fields.expiryDaaScore),
      fields.salt,
    ),
  );
}

export interface BuildStarkFlashTxParams {
  /** Sender's 64-byte (512-bit) secret key (Uint8Array of 64 bytes or 128-char hex) */
  secretKey: Uint8Array | string;
  /** Sender's Bech32m signatureless address (`csm1s...` / `csmtest1s...`) */
  senderAddress: string;
  /** Recipient's Bech32m signatureless address (`csm1s...` / `csmtest1s...`) */
  recipientAddress: string;
  /** Amount in kana (1 CSM = 10^8 kana) */
  amount: bigint;
  /** Fee in kana (minimum 1000) */
  fee: bigint;
  /** Current DAA score from node RPC */
  currentDaaScore: bigint;
}

/**
 * Build a pure signatureless `FLASH_STARK` transaction payload and prove ownership
 * of `senderAddress` via a Plonky3 STARK proof over the 64-byte secret key.
 */
export async function buildFlashTransaction(params: BuildStarkFlashTxParams): Promise<Uint8Array> {
  const skHex = typeof params.secretKey === 'string' ? params.secretKey.trim() : bytesToHex(params.secretKey);
  if (skHex.length !== 128) {
    throw new Error('secretKey must be 64 bytes (128 hex characters)');
  }

  const senderDecoded = decodeSignaturelessAddress(params.senderAddress);
  const recipientDecoded = decodeSignaturelessAddress(params.recipientAddress);

  const salt = randomFlashSalt();
  const expiryDaaScore = params.currentDaaScore + FLASH_EXPIRY_BUFFER;

  const fields: StarkFlashTxFields = {
    version: FLASH_VERSION,
    senderAddr: senderDecoded.rawAddress,
    recipientAddr: recipientDecoded.rawAddress,
    amount: params.amount,
    fee: params.fee,
    expiryDaaScore,
    salt,
  };

  const txHashBytes = computeFlashSighash(fields);
  const txHashHex = bytesToHex(txHashBytes);

  const proofHex = await proveSignaturelessAuth(skHex, senderDecoded.rawAddressHex, txHashHex);
  const authProof = hexToBytes(proofHex);

  return concat(
    FLASH_MAGIC,
    u16LE(fields.version),
    fields.senderAddr,
    fields.recipientAddr,
    u64LE(fields.amount),
    u64LE(fields.fee),
    u64LE(fields.expiryDaaScore),
    fields.salt,
    u32LE(authProof.length),
    authProof,
  );
}

/** Build and hex-encode a `FLASH_STARK` transaction payload for `submitFlashTransaction`. */
export async function buildFlashTransactionHex(params: BuildStarkFlashTxParams): Promise<string> {
  const bytes = await buildFlashTransaction(params);
  return bytesToHex(bytes);
}

export const FLASH_TX_DEFAULTS = {
  MIN_FEE_KANA: 1000n,
  getExpiryFor: (current: bigint) => current + FLASH_EXPIRY_BUFFER,
};
