// Trustless SMT proof verification - runs entirely in JS via WASM.
//
// Usage:
//   import { verifyBalance } from "@sahyadrinet/web3.js";
//   const balance = await verifyBalance(header.stateRoot, addressHex, proofBytes);
//
// The WASM module is loaded lazily on first call. No network requests.
// Works in Node.js, browsers, and React Native.

import { decodeWasmBase64 } from "./wasm-b64";

type WasmModule = {
  default: (input?: Uint8Array | { module_or_path: Uint8Array }) => Promise<unknown>;
  verify_smt_proof: (root: string, key: string, proof: Uint8Array) => string;
  is_smt_proof_valid: (root: string, key: string, proof: Uint8Array) => boolean;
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

/**
 * Verify an SMT inclusion proof against a trusted state root.
 * Returns the account balance as a decimal string on success.
 * Throws if the proof is invalid, or if root/key do not match.
 */
export async function verifyBalance(
  stateRootHex: string,
  accountKeyHex: string,
  proofBytes: Uint8Array,
): Promise<string> {
  const wasm = await loadWasm();
  return wasm.verify_smt_proof(stateRootHex, accountKeyHex, proofBytes);
}

/**
 * Boolean-only verify - returns true if the proof is valid.
 * Does not throw on invalid proof; returns false instead.
 */
export async function isSmtProofValid(
  stateRootHex: string,
  accountKeyHex: string,
  proofBytes: Uint8Array,
): Promise<boolean> {
  const wasm = await loadWasm();
  return wasm.is_smt_proof_valid(stateRootHex, accountKeyHex, proofBytes);
}

/** Warm up the WASM module without making a verify call. */
export async function initVerifier(): Promise<void> {
  await loadWasm();
}
