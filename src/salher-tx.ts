/**
 * Sahyadri Post-Quantum SALHER Transaction (`SALHER_TX`) builder.
 *
 * Matches `consensus/core/src/tx.rs` (`SalherTransaction`) byte-for-byte:
 * - Zero public keys / zero Dilithium or ECDSA signatures
 * - Stateful QROM ratchet (`state_index`: 0, 1, 2, ...)
 * - Canonical 2338 B epoch-0 payload (state_index < 16); 2322 B steady-state payload (state_index >= 16)
 */

import { sha3_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, decodeSignaturelessAddress, hexToBytes } from './address';
import { authorizeSalher, deriveSalherAddressHex } from './verify';

export const SALHER_TX_VERSION = 1;
export const SALHER_TX_MAGIC: Uint8Array = new TextEncoder().encode('SALHER_TX');
const SALHER_ID_DOMAIN = 'SAHYADRI_SALHER_ID';

export const FLASH_VERSION = SALHER_TX_VERSION;
export const FLASH_MAGIC = SALHER_TX_MAGIC;

export type SahyadriAddressPrefix = 'csm' | 'csmtest' | 'csmdev' | 'csmsim';

/**
 * Validate the exact NetworkId::to_prefixed() domain used by consensus.
 * Examples: sahyadri-mainnet, sahyadri-testnet-21, sahyadri-devnet, sahyadri-simnet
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

/** Return the address HRP that corresponds to a consensus NetworkId domain. */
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

export interface SalherTxFields {
  version: number;
  senderAddr: Uint8Array;    // 32 bytes
  recipientAddr: Uint8Array; // 32 bytes
  amount: bigint;
  fee: bigint;
  stateIndex: bigint;
  expiryDaaScore: bigint;
}

/** Deterministic unique `salher_id` matching `SalherTransaction::salher_id()`. */
export function computeSalherTxId(fields: SalherTxFields): Uint8Array {
  return sha3_256(
    concat(
      new TextEncoder().encode(SALHER_ID_DOMAIN),
      u16LE(fields.version),
      fields.senderAddr,
      fields.recipientAddr,
      u64LE(fields.amount),
      u64LE(fields.fee),
      u64LE(fields.stateIndex),
      u64LE(fields.expiryDaaScore),
    ),
  );
}

/**
 * Canonical signing body bytes matching `SalherTransaction::signing_bytes(network_domain.as_bytes())`.
 */
export function computeSalherSigningBytes(
  fields: SalherTxFields,
  networkDomain: string = 'sahyadri-mainnet',
): Uint8Array {
  const network = parseNetworkDomain(networkDomain);

  return concat(
    new TextEncoder().encode(network.domain),
    u16LE(fields.version),
    fields.senderAddr,
    fields.recipientAddr,
    u64LE(fields.amount),
    u64LE(fields.fee),
    u64LE(fields.stateIndex),
    u64LE(fields.expiryDaaScore),
  );
}

export interface BuildSalherTxParams {
  /** Sender's 32-byte (256-bit) SALHER master secret (Uint8Array of 32 bytes or 64-char hex) */
  secretKey: Uint8Array | string;
  /** Sender's Bech32m address (`csm1s...` / `csmtest1s...`) */
  senderAddress: string;
  /** Recipient's Bech32m address (`csm1s...` / `csmtest1s...`) */
  recipientAddress: string;
  /** Amount in kana (1 CSM = 10^8 kana) */
  amount: bigint;
  /** Fee in kana (minimum 1000) */
  fee: bigint;
  /** Monotonic on-chain SALHER ratchet index (0 for first spend, +1 per spend) */
  stateIndex: bigint;
  /** Current DAA score from node RPC */
  currentDaaScore: bigint;
  /** Exact NetworkId::to_prefixed() string, e.g. "sahyadri-mainnet" or "sahyadri-devnet" */
  networkDomain: string;
}

/**
 * Build a canonical `SALHER_TX` transaction payload and authorize it via WASM SALHER.
 */
export async function buildSalherTransaction(params: BuildSalherTxParams): Promise<Uint8Array> {
  const skHex = typeof params.secretKey === 'string'
    ? params.secretKey.trim()
    : bytesToHex(params.secretKey);

  if (!/^[0-9a-fA-F]{64}$/.test(skHex)) {
    throw new Error('SALHER master secret must be exactly 32 bytes (64 hexadecimal characters)');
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

  const derivedSenderHex = await deriveSalherAddressHex(skHex);
  if (derivedSenderHex.toLowerCase() !== senderDecoded.rawAddressHex.toLowerCase()) {
    throw new Error('secretKey does not derive the supplied senderAddress');
  }

  const amount = assertU64(params.amount, 'amount');
  const fee = assertU64(params.fee, 'fee');
  const stateIndex = assertU64(params.stateIndex, 'stateIndex');
  const currentDaaScore = assertU64(params.currentDaaScore, 'currentDaaScore');

  if (amount === 0n) {
    throw new Error('amount must be greater than zero');
  }

  if (fee < SALHER_TX_DEFAULTS.MIN_FEE_KANA) {
    throw new Error(`fee must be at least ${SALHER_TX_DEFAULTS.MIN_FEE_KANA} kana`);
  }

  const expiryDaaScore = currentDaaScore + FLASH_EXPIRY_BUFFER;
  assertU64(expiryDaaScore, 'expiryDaaScore');

  const fields: SalherTxFields = {
    version: SALHER_TX_VERSION,
    senderAddr: senderDecoded.rawAddress,
    recipientAddr: recipientDecoded.rawAddress,
    amount,
    fee,
    stateIndex,
    expiryDaaScore,
  };

  const signingBytes = computeSalherSigningBytes(fields, network.domain);
  const authHex = await authorizeSalher({
    masterSecretHex: skHex,
    senderAddrHex: senderDecoded.rawAddressHex,
    signingBytesHex: bytesToHex(signingBytes),
    stateIndex,
    networkDomain: network.domain,
    actionDomain: 'payment',
  });

  const authPayload = hexToBytes(authHex);
  const epoch = stateIndex / 16n;
  const expectedPayloadLen = epoch === 0n ? 2338 : 2322;
  if (authPayload.length !== expectedPayloadLen) {
    throw new Error(
      `Invalid SALHER payload size: expected ${expectedPayloadLen} bytes for state_index=${stateIndex}, got ${authPayload.length}`,
    );
  }

  return concat(
    SALHER_TX_MAGIC,
    u16LE(fields.version),
    fields.senderAddr,
    fields.recipientAddr,
    u64LE(fields.amount),
    u64LE(fields.fee),
    u64LE(fields.stateIndex),
    u64LE(fields.expiryDaaScore),
    u32LE(authPayload.length),
    authPayload,
  );
}

/** Build and hex-encode a `SALHER_TX` transaction payload for `submitSalherTransaction`. */
export async function buildSalherTransactionHex(params: BuildSalherTxParams): Promise<string> {
  const bytes = await buildSalherTransaction(params);
  return bytesToHex(bytes);
}

export const SALHER_TX_DEFAULTS = {
  MIN_FEE_KANA: 1000n,
  getExpiryFor: (current: bigint) => current + FLASH_EXPIRY_BUFFER,
};

// Backwards-compatible aliases
export const buildFlashTransaction = buildSalherTransaction;
export const buildFlashTransactionHex = buildSalherTransactionHex;
export const FLASH_TX_DEFAULTS = SALHER_TX_DEFAULTS;
export type StarkFlashTxFields = SalherTxFields;
export type BuildStarkFlashTxParams = BuildSalherTxParams;
