import assert from 'node:assert/strict';

import {
  generateMnemonic,
  validateMnemonic,
  mnemonicToEntropy,
  entropyToMnemonic,
  mnemonicToSeed64,
  mnemonicToSecretKey64,
  deriveSaqasSecretKey64,
  bytesToHex,
} from './dist/index.mjs';

const phrase12 = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

const expectedTrezorSeed =
  'c55257c360c07c72029aebc1b53c05ed' +
  '0362ada38ead3e3e9efa3708e5349553' +
  '1f09a6987599d18264c1e1c92f2cf141' +
  '630c7a3c4ab7c81b2f001698e7463b04';

assert.equal(validateMnemonic(phrase12), true);
assert.equal(bytesToHex(mnemonicToSeed64(phrase12, 'TREZOR')), expectedTrezorSeed);

// BIP39 entropy <-> mnemonic must be reversible.
const entropy12 = mnemonicToEntropy(phrase12);
assert.equal(entropy12.length, 16);
assert.equal(entropyToMnemonic(entropy12), phrase12);

// User explicitly chooses either 12 or 24 words.
const generated12 = generateMnemonic(128);
const generated24 = generateMnemonic(256);

assert.equal(generated12.split(' ').length, 12);
assert.equal(generated24.split(' ').length, 24);
assert.equal(mnemonicToEntropy(generated12).length, 16);
assert.equal(mnemonicToEntropy(generated24).length, 32);

// Same phrase/passphrase/account must always produce the same SAQAS key.
const keyA = mnemonicToSecretKey64(phrase12, 'TREZOR', 0);
const keyB = mnemonicToSecretKey64(phrase12, 'TREZOR', 0);
assert.equal(keyA.length, 64);
assert.deepEqual(keyA, keyB);

// Different account branches must not reuse the same SAQAS key.
const masterSeed = mnemonicToSeed64(phrase12, 'TREZOR');
const account0 = deriveSaqasSecretKey64(masterSeed, 0);
const account1 = deriveSaqasSecretKey64(masterSeed, 1);
assert.notDeepEqual(account0, account1);

for (const bytes of [entropy12, keyA, keyB, masterSeed, account0, account1]) {
  bytes.fill(0);
}

console.log('BIP39 standard vector + SAQAS HKDF tests passed.');
