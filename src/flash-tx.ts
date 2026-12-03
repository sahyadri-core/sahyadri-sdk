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
import { deriveSignaturelessAddressHex, proveSignaturelessAuth } from './verify';

export const FLASH_VERSION = 1;
export const FLASH_MAGIC: Uint8Array = new TextEncoder().encode('FLASH_STARK');
const STARK_FLASH_ID_DOMAIN = 'SAHYADRI_SFT_STARK_ID_V1';
const STARK_FLASH_CHALLENGE_DOMAIN = 'SAHYADRI_SFT_STARK_V1';

export type SahyadriAddressPrefix = 'csm' | 'csmtest' | 'csmdev' | 'csmsim';

/**
 * Validate the exact NetworkId::to_prefixed() domain used by consensus.
 *
 * Examples:
 *   sahyadri-mainnet
 *   sahyadri-testnet-21
 *   sahyadri-devnet
 *   sahyadri-simnet
 */
function parseNetworkDomain(domain: string): {
  domain: string;
  addressPrefix: SahyadriAddressPrefix;
} {
  if (typeof domain !== 'string') {
    throw new Error('networkDomain must be a string');
  }

  const match = /^sahyadri-(mainnet|testnet|devnet|simnet)(?:-(0|[1-9][0-9]*))?$/.exec(domain);
  if (!match) {
    throw new Error(
      'Invalid networkDomain. Expected sahyadri-mainnet, sahyadri-testnet-<suffix>, sahyadri-devnet or sahyadri-simnet',
    );
  }

  const networkType = match[1];
  const suffix = match[2];

  if (networkType === 'testnet' && suffix === undefined) {
    throw new Error('Testnet networkDomain must include its NetworkId suffix, for example sahyadri-testnet-21');
  }

  if (suffix !== undefined && BigInt(suffix) > 0xffff_ffffn) {
    throw new Error('networkDomain suffix exceeds the NetworkId u32 limit');
  }

  const prefixByNetwork: Record<string, SahyadriAddressPrefix> = {
    mainnet: 'csm',
    testnet: 'csmtest',
    devnet: 'csmdev',
    simnet: 'csmsim',
  };

  return {
    domain,
    addressPrefix: prefixByNetwork[networkType],
  };
}

/**
 * Return the address HRP that corresponds to a consensus NetworkId domain.
 */
export function addressPrefixForNetworkDomain(domain: string): SahyadriAddressPrefix {
  return parseNetworkDomain(domain).addressPrefix;
}

const MAX_U64 = 0xffff_ffff_ffff_ffffn;

function assertU64(value: bigint, name: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64) {
    throw new Error(`${name} must be a bigint in the u64 range`);
  }
  return value;
}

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

/**
 * 32-byte STARK challenge hash matching
 * StarkFlashTransaction::tx_hash(network_domain.as_bytes()).
 *
 * The domain must be the exact NetworkId::to_prefixed() value used by
 * the node, such as "sahyadri-mainnet" or "sahyadri-testnet-21".
 */
export function computeFlashSighash(
  fields: StarkFlashTxFields,
  networkDomain: string = 'sahyadri-mainnet',
): Uint8Array {
  const network = parseNetworkDomain(networkDomain);

  return sha3_256(
    concat(
      new TextEncoder().encode(STARK_FLASH_CHALLENGE_DOMAIN),
      new TextEncoder().encode(network.domain),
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
  /**
   * Exact NetworkId::to_prefixed() string from the node.
   * Example: "sahyadri-mainnet" or "sahyadri-testnet-21".
   */
  networkDomain: string;
}

/**
 * Build a pure signatureless `FLASH_STARK` transaction payload and prove ownership
 * of `senderAddress` via a Plonky3 STARK proof over the 64-byte secret key.
 */
export async function buildFlashTransaction(params: BuildStarkFlashTxParams): Promise<Uint8Array> {
  const skHex = typeof params.secretKey === 'string'
    ? params.secretKey.trim()
    : bytesToHex(params.secretKey);

  if (!/^[0-9a-fA-F]{128}$/.test(skHex)) {
    throw new Error('secretKey must be exactly 64 bytes (128 hexadecimal characters)');
  }

  const network = parseNetworkDomain(params.networkDomain);
  const senderDecoded = decodeSignaturelessAddress(params.senderAddress);
  const recipientDecoded = decodeSignaturelessAddress(params.recipientAddress);

  if (senderDecoded.prefix !== network.addressPrefix) {
    throw new Error(
      `Sender address prefix ${senderDecoded.prefix} does not match ${params.networkDomain}`,
    );
  }

  if (recipientDecoded.prefix !== network.addressPrefix) {
    throw new Error(
      `Recipient address prefix ${recipientDecoded.prefix} does not match ${params.networkDomain}`,
    );
  }

  if (senderDecoded.prefix !== recipientDecoded.prefix) {
    throw new Error('Sender and recipient addresses belong to different network types');
  }

  // Prevent a secret key from authorizing a transaction for a different sender.
  const derivedSenderHex = await deriveSignaturelessAddressHex(skHex);
  if (derivedSenderHex.toLowerCase() !== senderDecoded.rawAddressHex.toLowerCase()) {
    throw new Error('secretKey does not derive the supplied senderAddress');
  }

  const amount = assertU64(params.amount, 'amount');
  const fee = assertU64(params.fee, 'fee');
  const currentDaaScore = assertU64(params.currentDaaScore, 'currentDaaScore');

  if (amount === 0n) {
    throw new Error('amount must be greater than zero');
  }

  if (fee < FLASH_TX_DEFAULTS.MIN_FEE_KANA) {
    throw new Error(`fee must be at least ${FLASH_TX_DEFAULTS.MIN_FEE_KANA} kana`);
  }

  const expiryDaaScore = currentDaaScore + FLASH_EXPIRY_BUFFER;
  assertU64(expiryDaaScore, 'expiryDaaScore');

  const salt = randomFlashSalt();

  const fields: StarkFlashTxFields = {
    version: FLASH_VERSION,
    senderAddr: senderDecoded.rawAddress,
    recipientAddr: recipientDecoded.rawAddress,
    amount,
    fee,
    expiryDaaScore,
    salt,
  };

  const txHashBytes = computeFlashSighash(fields, network.domain);
  const txHashHex = bytesToHex(txHashBytes);

  // The WASM prover returns the canonical consensus proof envelope.
  const proofHex = await proveSignaturelessAuth(skHex, senderDecoded.rawAddressHex, txHashHex);
  const authProof = hexToBytes(proofHex);

  const maxProofEnvelopeBytes = 4 * 1024 * 1024 + 64;
  if (authProof.length === 0 || authProof.length > maxProofEnvelopeBytes) {
    throw new Error(`Invalid SAQAS proof envelope size: ${authProof.length} bytes`);
  }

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
