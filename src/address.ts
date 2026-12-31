// Pure signatureless Bech32m address encoding & decoding (Version 130 -> csm1s...).

import { deriveSarasAddressHex } from './verify';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
export const SIGNATURELESS_ADDRESS_VERSION = 130;

const REV_CHARSET: number[] = new Array(123).fill(100);
for (let i = 0; i < CHARSET.length; i++) {
  REV_CHARSET[CHARSET.charCodeAt(i)] = i;
}

function polymod(values: number[]): number {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    if (c0 & 0x01n) c ^= 0x98f2bc8e61n;
    if (c0 & 0x02n) c ^= 0x79b76d99e2n;
    if (c0 & 0x04n) c ^= 0xf33e5fb3c4n;
    if (c0 & 0x08n) c ^= 0xae2eabe2a8n;
    if (c0 & 0x10n) c ^= 0x1e4f43e470n;
  }
  return Number(c ^ 0x2bc830a3n);
}

function checksum(payload: number[], prefix: string): number {
  const prefixBytes: number[] = [];
  for (const c of prefix) prefixBytes.push(c.charCodeAt(0) & 0x1f);
  return polymod([...prefixBytes, 0, ...payload, 0, 0, 0, 0, 0, 0, 0, 0]);
}

function conv8to5(payload: number[]): number[] {
  const padding = payload.length % 5 === 0 ? 0 : 1;
  const fiveBit: number[] = new Array(Math.floor((payload.length * 8) / 5) + padding).fill(0);
  let currentIdx = 0;
  let buff = 0;
  let bits = 0;
  for (const c of payload) {
    buff = (buff << 8) | c;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      fiveBit[currentIdx++] = (buff >> bits) & 0x1f;
      buff &= (1 << bits) - 1;
    }
  }
  if (bits > 0) {
    fiveBit[currentIdx] = (buff << (5 - bits)) & 0x1f;
  }
  return fiveBit;
}

function conv5to8(payload: number[]): number[] {
  const eightBit: number[] = [];
  let buff = 0;
  let bits = 0;
  for (const c of payload) {
    buff = (buff << 5) | c;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      eightBit.push((buff >> bits) & 0xff);
      buff &= (1 << bits) - 1;
    }
  }
  return eightBit;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hexadecimal input');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    out[i / 2] = parseInt(clean.slice(i, i + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Encode a 32-byte signatureless account address into a Bech32m address
 * (`csm1s...` for mainnet, `csmtest1s...` for testnet).
 */
export function rawAddressToBech32m(
  rawAddr32: Uint8Array | string,
  prefix: 'csm' | 'csmtest' | 'csmsim' | 'csmdev' = 'csm',
): string {
  const addrBytes = typeof rawAddr32 === 'string' ? hexToBytes(rawAddr32) : rawAddr32;
  if (addrBytes.length !== 32) {
    throw new Error(`Signatureless address payload must be 32 bytes, got ${addrBytes.length}`);
  }
  const payloadBytes = [SIGNATURELESS_ADDRESS_VERSION, ...Array.from(addrBytes)];
  const fiveBitPayload = conv8to5(payloadBytes);
  const chk = checksum(fiveBitPayload, prefix);

  const chkFiveBit: number[] = [];
  for (let i = 7; i >= 0; i--) {
    chkFiveBit.push(Number((BigInt(chk) >> BigInt(5 * i)) & 0x1fn));
  }

  let result = prefix + '1';
  for (const d of fiveBitPayload) result += CHARSET[d];
  for (const d of chkFiveBit) result += CHARSET[d];
  return result;
}

/**
 * Derive a Bech32m signatureless address (`csm1s...`) directly from a 32-byte (256-bit) SARAS master secret.
 */
export async function secretKeyToAddress(
  masterSecret32: Uint8Array | string,
  prefix: 'csm' | 'csmtest' | 'csmsim' | 'csmdev' = 'csm',
): Promise<{ address: string; rawAddressHex: string }> {
  const skHex = typeof masterSecret32 === 'string' ? masterSecret32.trim() : bytesToHex(masterSecret32);
  if (!/^[0-9a-fA-F]{64}$/.test(skHex)) {
    throw new Error('SARAS master secret must be exactly 32 bytes (64 hexadecimal characters)');
  }
  const rawAddressHex = await deriveSarasAddressHex(skHex);
  const address = rawAddressToBech32m(rawAddressHex, prefix);
  return { address, rawAddressHex };
}

/** Check whether an address is a valid signatureless Sahyadri address (`csm1s...` / `csmtest1s...`). */
export function isValidAddress(addr: string): boolean {
  try {
    const decoded = decodeSignaturelessAddress(addr);
    return decoded.version === SIGNATURELESS_ADDRESS_VERSION && decoded.rawAddress.length === 32;
  } catch {
    return false;
  }
}

/**
 * Decode a Bech32m signatureless address (`csm1s...`) into its prefix, version (130),
 * and 32-byte SARAS address payload.
 */
export function decodeSignaturelessAddress(address: string): {
  prefix: string;
  version: number;
  rawAddress: Uint8Array;
  rawAddressHex: string;
} {
  const match = address.trim().toLowerCase().match(/^([a-z]+)1(.+)$/);
  if (!match) throw new Error('Invalid Bech32m address format');
  const [, prefix, payloadStr] = match;

  const addressU5: number[] = [];
  for (const ch of payloadStr) {
    const val = REV_CHARSET[ch.charCodeAt(0)];
    if (val === 100) throw new Error(`Invalid Bech32m character: ${ch}`);
    addressU5.push(val);
  }
  if (addressU5.length < 9) throw new Error('Address payload too short');

  const payloadU5 = addressU5.slice(0, addressU5.length - 8);
  const chkU5 = addressU5.slice(addressU5.length - 8);

  const expectedChk = checksum(payloadU5, prefix);
  for (let i = 0; i < 8; i++) {
    const expectedDigit = Number((BigInt(expectedChk) >> BigInt(5 * (7 - i))) & 0x1fn);
    if (chkU5[i] !== expectedDigit) {
      throw new Error('Invalid Bech32m address checksum');
    }
  }

  const payloadU8 = conv5to8(payloadU5);
  if (payloadU8.length !== 33) {
    throw new Error(`Expected 33 decoded bytes (version + 32-byte address), got ${payloadU8.length}`);
  }
  const version = payloadU8[0];
  if (version !== SIGNATURELESS_ADDRESS_VERSION) {
    throw new Error(`Unsupported address version ${version}; expected ${SIGNATURELESS_ADDRESS_VERSION}`);
  }
  const rawAddress = new Uint8Array(payloadU8.slice(1));
  return {
    prefix,
    version,
    rawAddress,
    rawAddressHex: bytesToHex(rawAddress),
  };
}

/** Legacy helper returning raw hex payload (version byte + 32-byte address). */
export function decodeAddressPayload(address: string): string {
  const { version, rawAddressHex } = decodeSignaturelessAddress(address);
  return version.toString(16).padStart(2, '0') + rawAddressHex;
}

export interface SecretKeyAddressCheck {
  matches: boolean;
  prefix: 'csm' | 'csmtest' | 'csmsim' | 'csmdev';
  derivedAddress: string;
  derivedRawHex: string;
  suppliedAddress: string;
  suppliedRawHex: string;
}

/**
 * Verify that a 32-byte SARAS master secret derives the supplied Bech32m signatureless address.
 */
export async function verifySecretKeyAddress(
  masterSecret32: Uint8Array | string,
  csmAddress: string,
): Promise<SecretKeyAddressCheck> {
  const decoded = decodeSignaturelessAddress(csmAddress);
  const prefix = (
    ['csm', 'csmtest', 'csmsim', 'csmdev'].includes(decoded.prefix) ? decoded.prefix : 'csm'
  ) as 'csm' | 'csmtest' | 'csmsim' | 'csmdev';
  const { address: derivedAddress, rawAddressHex: derivedRawHex } = await secretKeyToAddress(
    masterSecret32,
    prefix,
  );
  return {
    matches: derivedRawHex.toLowerCase() === decoded.rawAddressHex.toLowerCase(),
    prefix,
    derivedAddress,
    derivedRawHex,
    suppliedAddress: csmAddress.trim(),
    suppliedRawHex: decoded.rawAddressHex,
  };
}
