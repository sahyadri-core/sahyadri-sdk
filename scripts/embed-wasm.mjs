// Generate a base64-embedded loader from the compiled WASM binary.
// Run automatically via prebuild script in package.json.
import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

const wasmPath = join(root, 'src/verify/wasm/sahyadri_wasm_bg.wasm');
const outPath = join(root, 'src/verify/wasm-b64.ts');

const gluePath = join(root, 'src/verify/wasm/sahyadri_wasm.js');
let glue = readFileSync(gluePath, 'utf8');
if (glue.includes("new URL('sahyadri_wasm_bg.wasm', import.meta.url)")) {
  glue = glue.replace("new URL('sahyadri_wasm_bg.wasm', import.meta.url)", "undefined");
  writeFileSync(gluePath, glue);
}

const buf = readFileSync(wasmPath);
const b64 = buf.toString('base64');

const content = `// Auto-generated. Do not edit.
// Base64-encoded wasm-bindgen binary for sahyadri-plonky3 verify.
export const WASM_BASE64 = "${b64}";

export function decodeWasmBase64(): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(WASM_BASE64, "base64"));
  }
  const bin = atob(WASM_BASE64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
`;

writeFileSync(outPath, content);
console.log(`Generated ${outPath} (${b64.length} chars, ${buf.length} bytes wasm)`);
