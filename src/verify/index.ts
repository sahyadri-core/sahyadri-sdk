// Trustless SARAS authorization, SMT balance proofs, and chain proof verification via WASM.
// Runs entirely client-side with zero RPC trust.

import { decodeWasmBase64 } from "./wasm-b64";

type WasmModule = {
  default: (input?: Uint8Array | { module_or_path: Uint8Array }) => Promise<unknown>;
  verify_smt_proof: (root: string, key: string, proof: Uint8Array) => string;
  is_smt_proof_valid: (root: string, key: string, proof: Uint8Array) => boolean;
  verify_chain_proof: (proof: Uint8Array) => number;
  is_chain_proof_valid: (proof: Uint8Array) => boolean;
  inspect_chain_proof: (proof: Uint8Array) => {
    chain_depth: number;
    chain_commitment_hex: string;
  };
  saras_derive_address_wasm: (masterSecretHex: string) => string;
  saras_authorize_wasm: (
    masterSecretHex: string,
    senderAddrHex: string,
    signingBytesHex: string,
    stateIndex: bigint,
    networkDomain: string,
    actionDomain: string,
  ) => string;
  verify_dhet_wasm: (dhetBytes: Uint8Array, expectedGenesisHashHex: string, expectedGenesisRootHex: string) => boolean;
  inspect_dhet_wasm: (dhetBytes: Uint8Array) => string;
  saras_verify_wasm: (
    senderAddrHex: string,
    signingBytesHex: string,
    proofHex: string,
    stateIndex: bigint,
    onchainCommHex: string | null | undefined,
    networkDomain: string,
    actionDomain: string,
  ) => boolean;
};

let wasmPromise: Promise<WasmModule> | null = null;

async function loadWasm(): Promise<WasmModule> {
  if (wasmPromise) return wasmPromise;
  wasmPromise = (async () => {
    const mod = (await import("./wasm/sahyadri_wasm.js")) as unknown as WasmModule;
    const bytes = decodeWasmBase64();
    await mod.default({ module_or_path: bytes });
    return mod;
  })();
  return wasmPromise;
}

/** Warm up the WASM SARAS & verifier module. */
export async function initVerifier(): Promise<void> {
  await loadWasm();
}

/**
 * Derive the 32-byte SARAS account address (64-char hex)
 * from a 32-byte master secret (64-char hex).
 */
export async function deriveSarasAddressHex(masterSecretHex: string): Promise<string> {
  const wasm = await loadWasm();
  return wasm.saras_derive_address_wasm(masterSecretHex);
}

/** Alias for deriveSarasAddressHex. */
export const deriveSignaturelessAddressHex = deriveSarasAddressHex;

export interface AuthorizeSarasParams {
  masterSecretHex: string;
  senderAddrHex: string;
  signingBytesHex: string;
  stateIndex: bigint;
  networkDomain: string;
  actionDomain?: "payment" | "did";
}

/**
 * Generate a canonical SARAS authorization payload (hex) for arbitrary signing bytes
 * at any ratchet `stateIndex` and `networkDomain`.
 */
export async function authorizeSaras(params: AuthorizeSarasParams): Promise<string> {
  const wasm = await loadWasm();
  return wasm.saras_authorize_wasm(
    params.masterSecretHex,
    params.senderAddrHex,
    params.signingBytesHex,
    BigInt(params.stateIndex),
    params.networkDomain,
    params.actionDomain ?? "payment",
  );
}

export interface VerifySarasParams {
  senderAddrHex: string;
  signingBytesHex: string;
  proofHex: string;
  stateIndex: bigint;
  onchainCommHex?: string | null;
  networkDomain: string;
  actionDomain?: "payment" | "did";
}

/**
 * Verify a canonical SARAS authorization payload (hex) against on-chain `(stateIndex, onchainCommHex)`.
 */
export async function verifySaras(params: VerifySarasParams): Promise<boolean> {
  const wasm = await loadWasm();
  return wasm.saras_verify_wasm(
    params.senderAddrHex,
    params.signingBytesHex,
    params.proofHex,
    BigInt(params.stateIndex),
    params.onchainCommHex ?? null,
    params.networkDomain,
    params.actionDomain ?? "payment",
  );
}

/**
 * Verify an SMT inclusion proof against a trusted state root.
 * Returns the account balance as a decimal string on success.
 */
export async function verifyBalance(
  stateRootHex: string,
  accountKeyHex: string,
  proofBytes: Uint8Array,
): Promise<string> {
  const wasm = await loadWasm();
  return wasm.verify_smt_proof(stateRootHex, accountKeyHex, proofBytes);
}

/** Boolean-only SMT proof check. */
export async function isSmtProofValid(
  stateRootHex: string,
  accountKeyHex: string,
  proofBytes: Uint8Array,
): Promise<boolean> {
  const wasm = await loadWasm();
  return wasm.is_smt_proof_valid(stateRootHex, accountKeyHex, proofBytes);
}

/** Verify a serialized ChainProofBlob and return the proven chain depth. */
export async function verifyChainProof(proofBytes: Uint8Array): Promise<number> {
  const wasm = await loadWasm();
  return wasm.verify_chain_proof(proofBytes);
}

/** Boolean-only chain proof check. */
export async function isChainProofValid(proofBytes: Uint8Array): Promise<boolean> {
  const wasm = await loadWasm();
  return wasm.is_chain_proof_valid(proofBytes);
}

/** Inspect chain proof metadata without verifying. */
export async function inspectChainProof(
  proofBytes: Uint8Array,
): Promise<{ chain_depth: number; chain_commitment_hex: string }> {
  const wasm = await loadWasm();
  return wasm.inspect_chain_proof(proofBytes);
}

export interface DhetInfo {
  epochIndex: number;
  tipStepCount: number;
  blueWork: number;
  genesisHashHex: string;
  genesisRootHex: string;
  tipBlockHashHex: string;
  stateRootHex: string;
  dagRootHex: string;
  wireBytes: number;
}

/** Inspect a serialized DHET (Dhara O(1) Epoch Terminal) without full cryptographic verification. */
export async function inspectDhet(dhetBytes: Uint8Array): Promise<DhetInfo> {
  const wasm = await loadWasm();
  return JSON.parse(wasm.inspect_dhet_wasm(dhetBytes)) as DhetInfo;
}

/** Trustless O(1) verification of a serialized DHET proof against trusted genesis hash & state root. */
export async function verifyDhet(
  dhetBytes: Uint8Array,
  expectedGenesisHashHex: string,
  expectedGenesisRootHex: string,
): Promise<boolean> {
  const wasm = await loadWasm();
  return wasm.verify_dhet_wasm(dhetBytes, expectedGenesisHashHex, expectedGenesisRootHex);
}
