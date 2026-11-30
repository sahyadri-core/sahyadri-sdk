// Trustless Plonky3 STARK proving & verification in JS/Browser via WASM.
//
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
  derive_signatureless_address_wasm: (skHex: string) => string;
  prove_signatureless_auth_wasm: (
    skHex: string,
    senderAddrHex: string,
    txHashHex: string,
  ) => string;
  verify_signatureless_auth_wasm: (
    senderAddrHex: string,
    txHashHex: string,
    proofHex: string,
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

/** Warm up the WASM STARK prover/verifier module. */
export async function initVerifier(): Promise<void> {
  await loadWasm();
}

/**
 * Derive the 32-byte signatureless Sahyadri account address (64-char hex)
 * from a 64-byte (512-bit) secret key (128-char hex) using Poseidon2 over Goldilocks.
 */
export async function deriveSignaturelessAddressHex(skHex: string): Promise<string> {
  const wasm = await loadWasm();
  return wasm.derive_signatureless_address_wasm(skHex);
}

/**
 * Generate a serialized Plonky3 SignaturelessAuthProof (hex) authorizing `txHashHex`
 * for `senderAddrHex` using the 64-byte secret key `skHex`.
 */
export async function proveSignaturelessAuth(
  skHex: string,
  senderAddrHex: string,
  txHashHex: string,
): Promise<string> {
  const wasm = await loadWasm();
  return wasm.prove_signatureless_auth_wasm(skHex, senderAddrHex, txHashHex);
}

/**
 * Verify a serialized Plonky3 SignaturelessAuthProof (hex) against `senderAddrHex` and `txHashHex`.
 */
export async function verifySignaturelessAuth(
  senderAddrHex: string,
  txHashHex: string,
  proofHex: string,
): Promise<boolean> {
  const wasm = await loadWasm();
  return wasm.verify_signatureless_auth_wasm(senderAddrHex, txHashHex, proofHex);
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
