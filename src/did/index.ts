/**
 * Sahyadri Pure Signatureless Web5 DID (`DID_STARK`) implementation.
 *
 * - DID Format: `did:sahyadri:<csm_address>` where `<csm_address>` is a Bech32m
 *   `csm1s...` / `csmtest1s...` address derived from the 64-byte secret key.
 * - Zero public keys stored on-chain; zero Dilithium/asymmetric signatures.
 * - Authorized via Plonky3 STARK proofs over `didStarkChallengeHash`.
 */

import { bytesToHex, decodeSignaturelessAddress, isValidAddress } from '../address';
import { sha3 } from '../sha3';
import { proveSignaturelessAuth } from '../verify';

export interface CrestService {
  id: string;
  type: string;
  serviceEndpoint: string;
}

export interface CrestAuthentication {
  id: string;
  type: string;
}

export interface CrestDocument {
  context: string[];
  id: string;
  controller: string;
  csm_address: string;
  version_id: number;
  active: boolean;
  created_at: string;
  updated_at?: string;
  deactivated_at?: string;
  services: CrestService[];
  authentication: CrestAuthentication[];
}

export interface DidResolutionResult {
  didResolutionMetadata: { contentType: string; error?: string };
  didDocument: CrestDocument | null;
  didDocumentMetadata: { versionId: number; deactivated: boolean };
}

export const DID_PREFIX = 'did:sahyadri:';
export const DID_METHOD = 'sahyadri';

export function isValidDidFormat(did: string): boolean {
  if (!did.startsWith(DID_PREFIX)) return false;
  const addr = did.slice(DID_PREFIX.length);
  return isValidAddress(addr);
}

export function parseDid(did: string): { method: string; identifier: string } | null {
  if (!isValidDidFormat(did)) return null;
  const parts = did.split(':');
  if (parts.length !== 3) return null;
  return { method: parts[1], identifier: parts[2] };
}

export function addressToDid(csmAddress: string): string {
  if (!isValidAddress(csmAddress)) {
    throw new Error('DID requires a valid signatureless address (csm1s... / csmtest1s...)');
  }
  return `${DID_PREFIX}${csmAddress}`;
}

export class CrestBuilder {
  private doc: CrestDocument;

  constructor(did: string, csmAddress: string) {
    this.doc = {
      context: ['https://www.w3.org/ns/did/v1', 'https://sahyadri.network/did/v1'],
      id: did,
      controller: did,
      csm_address: csmAddress,
      version_id: 1,
      active: true,
      created_at: new Date().toISOString(),
      services: [],
      authentication: [{ id: '#zk-auth-1', type: 'Plonky3StarkPreimage2026' }],
    };
  }

  static new(did: string, csmAddress: string): CrestBuilder {
    return new CrestBuilder(did, csmAddress);
  }

  addService(service: CrestService): this {
    if (!service.id.startsWith('#')) service.id = '#' + service.id;
    this.doc.services.push(service);
    return this;
  }

  setVersion(version: number): this {
    this.doc.version_id = version;
    return this;
  }

  build(): CrestDocument {
    return { ...this.doc };
  }
}

function putStrLE(out: number[], s: string): void {
  const bytes = new TextEncoder().encode(s);
  const len = bytes.length;
  out.push(len & 0xff);
  out.push((len >>> 8) & 0xff);
  out.push((len >>> 16) & 0xff);
  out.push((len >>> 24) & 0xff);
  for (const b of bytes) out.push(b);
}

function putU64LE(out: number[], n: number): void {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, BigInt(n), true);
  for (const b of buf) out.push(b);
}

/**
 * Deterministic 32-byte challenge hash mirroring `did_stark_challenge_hash`
 * in `consensus/src/pipeline/virtual_processor/did_changes.rs`.
 */
export function didStarkChallengeHash(
  opTag: 'did:create' | 'did:update' | 'did:deactivate',
  did: string,
  csmAddress: string,
  document: string,
  version: number,
  timestamp: number,
): Uint8Array {
  const out: number[] = [];
  putStrLE(out, opTag);
  putStrLE(out, did);
  putStrLE(out, csmAddress);
  putStrLE(out, document);
  putU64LE(out, version);
  putU64LE(out, timestamp);

  const domain = new TextEncoder().encode('SAHYADRI_DID_STARK_CHALLENGE_V1');
  const combined = new Uint8Array(domain.length + out.length);
  combined.set(domain, 0);
  combined.set(out, domain.length);
  return sha3(combined);
}

/**
 * Generate a serialized Plonky3 STARK proof (hex) authorizing a signatureless DID operation
 * (`did:create`, `did:update`, or `did:deactivate`).
 */
export async function proveDidStarkOperation(params: {
  secretKey: Uint8Array | string;
  csmAddress: string;
  opTag: 'did:create' | 'did:update' | 'did:deactivate';
  did: string;
  document: string;
  version: number;
  timestamp: number;
}): Promise<{ proofHex: string; challengeHex: string }> {
  const skHex = typeof params.secretKey === 'string' ? params.secretKey.trim() : bytesToHex(params.secretKey);
  if (skHex.length !== 128) {
    throw new Error('secretKey must be 64 bytes (128 hex characters)');
  }
  const decoded = decodeSignaturelessAddress(params.csmAddress);
  const challengeBytes = didStarkChallengeHash(
    params.opTag,
    params.did,
    params.csmAddress,
    params.document,
    params.version,
    params.timestamp,
  );
  const challengeHex = bytesToHex(challengeBytes);
  const proofHex = await proveSignaturelessAuth(skHex, decoded.rawAddressHex, challengeHex);
  return { proofHex, challengeHex };
}

export function resolveDidLocally(
  did: string,
  store: Map<string, CrestDocument>,
): DidResolutionResult {
  if (!isValidDidFormat(did)) {
    return {
      didResolutionMetadata: { contentType: 'application/did+json', error: 'invalidDid' },
      didDocument: null,
      didDocumentMetadata: { versionId: 0, deactivated: false },
    };
  }
  const doc = store.get(did);
  if (!doc) {
    return {
      didResolutionMetadata: { contentType: 'application/did+json', error: 'notFound' },
      didDocument: null,
      didDocumentMetadata: { versionId: 0, deactivated: false },
    };
  }
  return {
    didResolutionMetadata: { contentType: 'application/did+json' },
    didDocument: doc,
    didDocumentMetadata: { versionId: doc.version_id, deactivated: !doc.active },
  };
}

export function createDidCommService(endpoint: string, id: string = '#didcomm'): CrestService {
  return { id, type: 'DIDCommMessaging', serviceEndpoint: endpoint };
}

export function createLinkedDomainsService(origin: string, id: string = '#domains'): CrestService {
  return { id, type: 'LinkedDomains', serviceEndpoint: origin };
}
