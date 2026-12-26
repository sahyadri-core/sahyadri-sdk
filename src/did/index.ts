/**
 * Sahyadri Pure Signatureless Web5 DID (`DID_SARAS`) implementation.
 *
 * - DID Format: `did:sahyadri:<csm_address>` where `<csm_address>` is a Bech32m
 *   `csm1s...` / `csmtest1s...` address derived from the 32-byte SARAS master secret.
 * - Zero public keys stored on-chain; zero Dilithium/asymmetric signatures.
 * - Authorized via SARAS authorization payloads over `didStarkChallengeHash`.
 */

import { bytesToHex, decodeSignaturelessAddress, isValidAddress } from '../address';
import { sha3 } from '../sha3';
import { authorizeSaras, deriveSarasAddressHex } from '../verify';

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
  didDocument: CrestDocument | Record<string, unknown> | null;
  didDocumentMetadata: {
    versionId: number;
    deactivated: boolean;
    createdAt?: number;
    csmAddress?: string;
  };
}

export interface DidAddressResolutionResult {
  found: boolean;
  did: string | null;
  document: Record<string, unknown> | null;
  error?: string;
}

export interface DidRpcTransport {
  call(method: string, params: any): Promise<any>;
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
      authentication: [{ id: '#zk-auth-1', type: 'SarasQromRatchet2026' }],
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

  const domain = new TextEncoder().encode('SAHYADRI_DID_SARAS_CHALLENGE_V1');
  const combined = new Uint8Array(domain.length + out.length);
  combined.set(domain, 0);
  combined.set(out, domain.length);
  return sha3(combined);
}

/**
 * Generate a serialized SARAS authorization payload (hex) authorizing a signatureless DID operation
 * (`did:create`, `did:update`, or `did:deactivate`).
 */
export async function proveDidSarasOperation(params: {
  secretKey: Uint8Array | string;
  csmAddress: string;
  opTag: 'did:create' | 'did:update' | 'did:deactivate';
  did: string;
  document: string;
  version: number;
  timestamp: number;
  stateIndex?: bigint | number;
}): Promise<{ proofHex: string; challengeHex: string }> {
  const skHex = typeof params.secretKey === 'string' ? params.secretKey.trim() : bytesToHex(params.secretKey);
  if (!/^[0-9a-fA-F]{64}$/.test(skHex)) {
    throw new Error('SARAS master secret must be exactly 32 bytes (64 hexadecimal characters)');
  }

  if (!Number.isSafeInteger(params.version) || params.version < 1) {
    throw new Error('DID version must be a positive safe integer');
  }
  if (!Number.isSafeInteger(params.timestamp) || params.timestamp <= 0) {
    throw new Error('DID timestamp must be a positive safe integer in Unix seconds');
  }

  const decoded = decodeSignaturelessAddress(params.csmAddress);
  const derivedAddress = await deriveSarasAddressHex(skHex);
  if (derivedAddress.toLowerCase() !== decoded.rawAddressHex.toLowerCase()) {
    throw new Error('DID secretKey does not derive the supplied csmAddress');
  }
  const challengeBytes = didStarkChallengeHash(
    params.opTag,
    params.did,
    params.csmAddress,
    params.document,
    params.version,
    params.timestamp,
  );
  const challengeHex = bytesToHex(challengeBytes);
  const stateIndex = params.stateIndex !== undefined ? BigInt(params.stateIndex) : BigInt(params.version - 1);
  if (stateIndex < 0n) {
    throw new Error('SARAS stateIndex must be non-negative');
  }
  const proofHex = await authorizeSaras({
    masterSecretHex: skHex,
    senderAddrHex: decoded.rawAddressHex,
    signingBytesHex: challengeHex,
    stateIndex,
    networkDomain: decoded.prefix,
    actionDomain: 'did',
  });
  return { proofHex, challengeHex };
}

export const proveDidStarkOperation = proveDidSarasOperation;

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


// ============================================================
// DID_SARAS RPC client
// ============================================================

const MAX_DID_DOCUMENT_BYTES = 16 * 1024;

function didTimestamp(value?: number): number {
  const timestamp = value ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Error('DID timestamp must be a positive safe integer in Unix seconds');
  }
  return timestamp;
}

function normalizeDidDocument(document: string | Record<string, unknown>): string {
  const raw = typeof document === 'string' ? document : JSON.stringify(document);

  if (!raw || new TextEncoder().encode(raw).length > MAX_DID_DOCUMENT_BYTES) {
    throw new Error(`DID document must be non-empty and at most ${MAX_DID_DOCUMENT_BYTES} UTF-8 bytes`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('DID document must contain valid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('DID document JSON must be an object');
  }

  return raw;
}

function parseRemoteDidDocument(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Node returned a DID document that is not valid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Node returned a DID document that is not a JSON object');
  }

  return parsed as Record<string, unknown>;
}

function responseError(response: any, operation: string): void {
  if (!response) {
    throw new Error(`${operation}: node returned an empty response`);
  }

  if (response.error) {
    const detail = typeof response.error === 'string'
      ? response.error
      : response.error.message ?? JSON.stringify(response.error);
    throw new Error(`${operation} rejected: ${detail}`);
  }
}

function submittedTransactionId(response: any, operation: string): string {
  responseError(response, operation);

  const id = response.transaction_id ?? response.transactionId;
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`${operation}: node returned no transaction ID`);
  }

  return id;
}

function safeVersion(value: unknown): number {
  const version = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(`Node returned an invalid DID version: ${String(value)}`);
  }
  return version;
}

/**
 * SDK client for pure signatureless DID_SARAS operations.
 *
 * RPC wire compatibility:
 * - public_key_hex/current_public_key_hex are always empty.
 * - signature carries the canonical SARAS authorization payload as hexadecimal.
 * - no ECDSA, Dilithium, ML-DSA, or other conventional signature is created.
 */
export class DidClient {
  private readonly rpc: DidRpcTransport;
  private readonly secretKey: string;
  public readonly csmAddress: string;

  constructor(
    rpc: DidRpcTransport,
    secretKey: Uint8Array | string,
    csmAddress: string,
  ) {
    this.rpc = rpc;
    this.secretKey = typeof secretKey === 'string'
      ? secretKey.trim().toLowerCase()
      : bytesToHex(secretKey);

    if (!/^[0-9a-f]{128}$/.test(this.secretKey)) {
      throw new Error('DID client requires an exact 32-byte SARAS master secret');
    }

    if (!isValidAddress(csmAddress)) {
      throw new Error('DID client requires a valid signatureless CSM address');
    }

    this.csmAddress = csmAddress;
  }

  private didForAddress(): string {
    return addressToDid(this.csmAddress);
  }

  private assertDidOwnedByWallet(did: string): void {
    if (!isValidDidFormat(did)) {
      throw new Error('Invalid did:sahyadri identifier');
    }

    const identifier = did.slice(DID_PREFIX.length);
    const expected = decodeSignaturelessAddress(this.csmAddress);
    const supplied = decodeSignaturelessAddress(identifier);

    if (
      expected.prefix !== supplied.prefix ||
      expected.rawAddressHex.toLowerCase() !== supplied.rawAddressHex.toLowerCase()
    ) {
      throw new Error('DID is not controlled by this signatureless wallet');
    }
  }

  private async resolveRaw(did: string): Promise<any> {
    const response = await this.rpc.call('resolveDid', { did });
    if (!response) throw new Error('resolveDid returned an empty response');
    if (response.error && response.found !== false) {
      responseError(response, 'resolveDid');
    }
    return response;
  }

  /**
   * Create a DID document. The identifier is deterministically derived
   * from this wallet's signatureless address.
   */
  async create(
    document: string | Record<string, unknown>,
    options: { timestamp?: number } = {},
  ): Promise<{ did: string; transactionId: string }> {
    const did = this.didForAddress();
    const documentJson = normalizeDidDocument(document);
    const timestamp = didTimestamp(options.timestamp);

    const proof = await proveDidStarkOperation({
      secretKey: this.secretKey,
      csmAddress: this.csmAddress,
      opTag: 'did:create',
      did,
      document: documentJson,
      version: 1,
      timestamp,
    });

    const response = await this.rpc.call('submitDidCreate', {
      sender: this.csmAddress,
      did,
      document: documentJson,
      public_key_hex: '',
      signature: proof.proofHex,
      nonce: 0,
      purposes: '',
      services: '',
      timestamp,
    });

    return {
      did,
      transactionId: submittedTransactionId(response, 'DID_SARAS create'),
    };
  }

  /**
   * Update an active DID. The current on-chain version is resolved first;
   * the proof binds to version + 1 and to the exact document bytes submitted.
   */
  async update(
    did: string,
    document: string | Record<string, unknown>,
    options: { timestamp?: number } = {},
  ): Promise<string> {
    this.assertDidOwnedByWallet(did);

    const current = await this.resolveRaw(did);
    if (!current.found || !current.active) {
      throw new Error('Cannot update a DID that is missing or deactivated');
    }

    const currentVersion = safeVersion(current.version);
    if (currentVersion >= Number.MAX_SAFE_INTEGER) {
      throw new Error('DID version is too large for safe SDK proof construction');
    }

    const nextVersion = currentVersion + 1;
    const documentJson = normalizeDidDocument(document);
    const timestamp = didTimestamp(options.timestamp);

    const proof = await proveDidStarkOperation({
      secretKey: this.secretKey,
      csmAddress: this.csmAddress,
      opTag: 'did:update',
      did,
      document: documentJson,
      version: nextVersion,
      timestamp,
    });

    const response = await this.rpc.call('submitDidUpdate', {
      sender: this.csmAddress,
      did,
      current_public_key_hex: '',
      // Native RPC currently uses this legacy-named field for the JSON document.
      new_public_key_hex: documentJson,
      signature: proof.proofHex,
      nonce: 0,
      add_services: '',
      remove_services: '',
      purposes: '',
      timestamp,
    });

    return submittedTransactionId(response, 'DID_SARAS update');
  }

  /**
   * Deactivate an active DID. The proof binds to the next version and
   * the empty document string used by consensus for DDEC_STARK.
   */
  async deactivate(
    did: string,
    options: { timestamp?: number } = {},
  ): Promise<string> {
    this.assertDidOwnedByWallet(did);

    const current = await this.resolveRaw(did);
    if (!current.found || !current.active) {
      throw new Error('Cannot deactivate a DID that is missing or already deactivated');
    }

    const currentVersion = safeVersion(current.version);
    if (currentVersion >= Number.MAX_SAFE_INTEGER) {
      throw new Error('DID version is too large for safe SDK proof construction');
    }

    const timestamp = didTimestamp(options.timestamp);

    const proof = await proveDidStarkOperation({
      secretKey: this.secretKey,
      csmAddress: this.csmAddress,
      opTag: 'did:deactivate',
      did,
      document: '',
      version: currentVersion + 1,
      timestamp,
    });

    const response = await this.rpc.call('submitDidDeactivate', {
      sender: this.csmAddress,
      did,
      public_key_hex: '',
      signature: proof.proofHex,
      nonce: 0,
      reason: '',
      timestamp,
    });

    return submittedTransactionId(response, 'DID_SARAS deactivate');
  }

  /**
   * Resolve a DID through the node RPC. The returned JSON document is
   * parsed into a JavaScript object; deactivated documents remain readable.
   */
  async resolve(did: string): Promise<DidResolutionResult> {
    if (!isValidDidFormat(did)) {
      return {
        didResolutionMetadata: {
          contentType: 'application/did+json',
          error: 'invalidDid',
        },
        didDocument: null,
        didDocumentMetadata: { versionId: 0, deactivated: false },
      };
    }

    const response = await this.resolveRaw(did);

    if (!response.found) {
      return {
        didResolutionMetadata: {
          contentType: 'application/did+json',
          error: response.error ? 'notFound' : 'notFound',
        },
        didDocument: null,
        didDocumentMetadata: { versionId: 0, deactivated: false },
      };
    }

    const document = parseRemoteDidDocument(response.document);
    if (!document) {
      return {
        didResolutionMetadata: {
          contentType: 'application/did+json',
          error: 'invalidDidDocument',
        },
        didDocument: null,
        didDocumentMetadata: { versionId: 0, deactivated: false },
      };
    }

    return {
      didResolutionMetadata: { contentType: 'application/did+json' },
      didDocument: document,
      didDocumentMetadata: {
        versionId: Number(response.version ?? 0),
        deactivated: response.active === false,
        ...(response.created_at !== undefined
          ? { createdAt: Number(response.created_at) }
          : {}),
        ...(response.csm_address !== undefined
          ? { csmAddress: String(response.csm_address) }
          : {}),
      },
    };
  }

  /** Resolve the DID associated with a signatureless address. */
  async resolveByAddress(address: string): Promise<DidAddressResolutionResult> {
    if (!isValidAddress(address)) {
      throw new Error('resolveByAddress requires a valid signatureless CSM address');
    }

    const response = await this.rpc.call('resolveDidByAddress', { address });
    if (!response) throw new Error('resolveDidByAddress returned an empty response');

    if (!response.found) {
      return {
        found: false,
        did: null,
        document: null,
        ...(response.error ? { error: String(response.error) } : {}),
      };
    }

    return {
      found: true,
      did: typeof response.did === 'string' ? response.did : null,
      document: parseRemoteDidDocument(response.document),
    };
  }
}
