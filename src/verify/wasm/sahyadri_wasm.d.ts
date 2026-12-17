/* tslint:disable */
/* eslint-disable */
/**
 * Verify a serialized SARAS authorization payload (hex) against `sender_addr_hex` and `tx_hash_hex`.
 */
export function verify_signatureless_auth_wasm(sender_addr_hex: string, tx_hash_hex: string, proof_hex: string): boolean;
/**
 * Trustless O(1) verification of a serialized `DHET` (Dhara Epoch Terminal) proof
 * against trusted `expected_genesis_hash_hex` and `expected_genesis_root_hex`.
 */
export function verify_dhet_wasm(dhet_bytes: Uint8Array, expected_genesis_hash_hex: string, expected_genesis_root_hex: string): boolean;
/**
 * Derive a 32-byte SARAS address (64-char hex) from a 32-byte master secret (64-char hex).
 */
export function saras_derive_address_wasm(master_secret_hex: string): string;
/**
 * Derive a 32-byte signatureless Sahyadri address (64-char hex) from a 64-byte secret key (128-char hex).
 */
export function derive_signatureless_address_wasm(sk_hex: string): string;
/**
 * Generate a serialized SARAS authorization payload (hex) authorizing `tx_hash_hex`
 * for `sender_addr_hex` using secret key material `sk_hex` at `state_index`.
 */
export function prove_signatureless_auth_wasm(sk_hex: string, sender_addr_hex: string, tx_hash_hex: string): string;
/**
 * Verify a canonical SARAS authorization payload (hex) against on-chain `(state_index, onchain_comm_hex)`.
 */
export function saras_verify_wasm(sender_addr_hex: string, signing_bytes_hex: string, proof_hex: string, state_index: bigint, onchain_comm_hex: string | null | undefined, network_domain: string, action_domain: string): boolean;
/**
 * Inspect a serialized `DHET` (Dhara Epoch Terminal) blob without full verification.
 * Returns JSON with epoch_index, tip_step_count, blue_work, and hex hashes/roots.
 */
export function inspect_dhet_wasm(dhet_bytes: Uint8Array): string;
/**
 * Generate a canonical SARAS authorization payload (hex) for arbitrary signing bytes
 * at any ratchet `state_index`, `network_domain` (e.g. "sahyadri-mainnet", "sahyadri-devnet", "csm"),
 * and `action_domain` ("payment" | "did").
 */
export function saras_authorize_wasm(master_secret_hex: string, sender_addr_hex: string, signing_bytes_hex: string, state_index: bigint, network_domain: string, action_domain: string): string;
/**
 * Returns the version of the Sahyadri framework.
 * @category General
 */
export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly derive_signatureless_address_wasm: (a: number, b: number, c: number) => void;
  readonly inspect_dhet_wasm: (a: number, b: number, c: number) => void;
  readonly prove_signatureless_auth_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
  readonly saras_authorize_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint, i: number, j: number, k: number, l: number) => void;
  readonly saras_derive_address_wasm: (a: number, b: number, c: number) => void;
  readonly saras_verify_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint, i: number, j: number, k: number, l: number, m: number, n: number) => void;
  readonly verify_dhet_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
  readonly verify_signatureless_auth_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
  readonly version: (a: number) => void;
  readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
  readonly __wbindgen_export_0: (a: number, b: number) => number;
  readonly __wbindgen_export_1: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_export_2: (a: number, b: number, c: number) => void;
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
