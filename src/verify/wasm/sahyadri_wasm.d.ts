/* tslint:disable */
/* eslint-disable */
/**
 * Derive a 32-byte signatureless Sahyadri address (64-char hex) from a 64-byte secret key (128-char hex).
 */
export function derive_signatureless_address_wasm(sk_hex: string): string;
/**
 * Boolean-only chain proof check.
 */
export function is_chain_proof_valid(proof_bytes: Uint8Array): boolean;
/**
 * Boolean-only SMT check — returns true if valid.
 */
export function is_smt_proof_valid(state_root_hex: string, account_key_hex: string, proof_bytes: Uint8Array): boolean;
/**
 * Generate a serialized Plonky3 SignaturelessAuthProof (hex) authorizing `tx_hash_hex`
 * for `sender_addr_hex` using the 64-byte secret key `sk_hex`.
 */
export function prove_signatureless_auth_wasm(sk_hex: string, sender_addr_hex: string, tx_hash_hex: string): string;
/**
 * Verify a serialized ChainProofBlob.
 * Returns the chain depth (number of blocks proven) on success.
 * Trustless: cryptographic proof is the authority, not the RPC.
 */
export function verify_chain_proof(proof_bytes: Uint8Array): number;
/**
 * Verify a serialized Plonky3 SignaturelessAuthProof (hex) against `sender_addr_hex` and `tx_hash_hex`.
 */
export function verify_signatureless_auth_wasm(sender_addr_hex: string, tx_hash_hex: string, proof_hex: string): boolean;
/**
 * Inspect a chain proof without verifying.
 * Returns { chain_depth: number, chain_commitment_hex: string }.
 */
export function inspect_chain_proof(proof_bytes: Uint8Array): any;
/**
 * Verify an SMT inclusion proof against a trusted state root.
 * Returns the account value (first limb) on success.
 */
export function verify_smt_proof(state_root_hex: string, account_key_hex: string, proof_bytes: Uint8Array): string;
/**
 * Returns the version of the Sahyadri framework.
 * @category General
 */
export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly derive_signatureless_address_wasm: (a: number, b: number, c: number) => void;
  readonly inspect_chain_proof: (a: number, b: number, c: number) => void;
  readonly is_chain_proof_valid: (a: number, b: number) => number;
  readonly is_smt_proof_valid: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
  readonly prove_signatureless_auth_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
  readonly verify_chain_proof: (a: number, b: number, c: number) => void;
  readonly verify_signatureless_auth_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
  readonly verify_smt_proof: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
  readonly version: (a: number) => void;
  readonly __wbindgen_export_0: (a: number) => void;
  readonly __wbindgen_export_1: (a: number, b: number) => number;
  readonly __wbindgen_export_2: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
  readonly __wbindgen_export_3: (a: number, b: number, c: number) => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
