import assert from 'node:assert/strict';

import {
  Wallet,
  generateMnemonic,
  mnemonicToSalherSecret32,
  secretKeyToAddress,
  createShamirBackupShares,
  restoreShamirBackupShares,
} from './dist/index.mjs';

const backupPassphrase = 'Sahyadri independent backup password 2026';
const bip39Passphrase = 'Trust Wallet optional BIP39 passphrase';

function combinationsOfThree(values) {
  const result = [];

  for (let i = 0; i < values.length; i++) {
    for (let j = i + 1; j < values.length; j++) {
      for (let k = j + 1; k < values.length; k++) {
        result.push([values[i], values[j], values[k]]);
      }
    }
  }

  return result;
}

async function addressFor(mnemonic, passphrase = '') {
  const secret = mnemonicToSalherSecret32(mnemonic, passphrase);

  try {
    return (await secretKeyToAddress(secret, 'csm')).address;
  } finally {
    secret.fill(0);
  }
}

// ---- 24 words: every possible 3-of-5 subset ----
const phrase24 = generateMnemonic(256);
const address24 = await addressFor(phrase24, bip39Passphrase);

const shares24 = await createShamirBackupShares(phrase24, {
  backupPassphrase,
  bip39Passphrase,
  expectedAddress: address24,
  threshold: 3,
  totalShares: 5,
});

assert.equal(shares24.length, 5);
assert.ok(shares24.every((share) => share.startsWith('SAQB2.')));

const subsets = combinationsOfThree(shares24);
assert.equal(subsets.length, 10);

for (const subset of subsets) {
  const restored = await restoreShamirBackupShares(
    subset,
    backupPassphrase,
    address24,
  );

  assert.equal(restored.mnemonic, phrase24);
  assert.equal(restored.bip39Passphrase, bip39Passphrase);
  assert.equal(restored.address, address24);

  const expectedKey = mnemonicToSalherSecret32(
    phrase24,
    bip39Passphrase,
  );

  assert.deepEqual(restored.secretKey, expectedKey);

  restored.secretKey.fill(0);
  expectedKey.fill(0);
}

// ---- 12 words: restore original phrase too ----
const phrase12 =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const address12 = await addressFor(phrase12);

const shares12 = await createShamirBackupShares(phrase12, {
  backupPassphrase,
  expectedAddress: address12,
  threshold: 3,
  totalShares: 5,
});

const restored12 = await restoreShamirBackupShares(
  [shares12[0], shares12[2], shares12[4]],
  backupPassphrase,
  address12,
);

assert.equal(restored12.mnemonic, phrase12);
assert.equal(restored12.bip39Passphrase, '');
assert.equal(restored12.address, address12);
restored12.secretKey.fill(0);

// ---- Wrong backup password ----
await assert.rejects(
  () => restoreShamirBackupShares(
    [shares24[0], shares24[1], shares24[2]],
    'Definitely the wrong backup password 2026',
    address24,
  ),
  /authenticate SAQB2 share/,
);

// ---- Wrong independently supplied address ----
const otherPhrase = generateMnemonic(128);
const otherAddress = await addressFor(otherPhrase);

await assert.rejects(
  () => restoreShamirBackupShares(
    [shares24[0], shares24[1], shares24[2]],
    backupPassphrase,
    otherAddress,
  ),
  /not bound to the expected CSM address/,
);

// ---- Mixed backup generations ----
const secondGeneration = await createShamirBackupShares(phrase24, {
  backupPassphrase,
  bip39Passphrase,
  expectedAddress: address24,
  threshold: 3,
  totalShares: 5,
});

await assert.rejects(
  () => restoreShamirBackupShares(
    [shares24[0], secondGeneration[1], shares24[2]],
    backupPassphrase,
    address24,
  ),
  /different SAQB2 backup sets/,
);

// ---- Insufficient shares ----
await assert.rejects(
  () => restoreShamirBackupShares(
    [shares24[0], shares24[1]],
    backupPassphrase,
    address24,
  ),
  /exactly 3 shares/,
);

// ---- Duplicate shares ----
await assert.rejects(
  () => restoreShamirBackupShares(
    [shares24[0], shares24[0], shares24[2]],
    backupPassphrase,
    address24,
  ),
  /Duplicate Shamir share index/,
);

// ---- Alter ciphertext ----
const tampered = [...shares24];
const headerBase64Length = Math.ceil((140 * 8) / 6);
const tamperAt = 6 + headerBase64Length + 10;
const oldChar = tampered[0][tamperAt];

tampered[0] =
  tampered[0].slice(0, tamperAt) +
  (oldChar === 'A' ? 'B' : 'A') +
  tampered[0].slice(tamperAt + 1);

await assert.rejects(
  () => restoreShamirBackupShares(
    [tampered[0], shares24[1], shares24[2]],
    backupPassphrase,
    address24,
  ),
);

// ---- SDK Wallet methods ----
const wallet = new Wallet();
await wallet.importMnemonic(phrase24, bip39Passphrase);

const walletShares = await wallet.createShamirBackupShares({
  backupPassphrase,
  threshold: 3,
  totalShares: 5,
});

// The user re-imports three exported cards to verify the backup.
assert.equal(
  await wallet.verifyShamirBackupShares(
    [walletShares[0], walletShares[2], walletShares[4]],
    backupPassphrase,
  ),
  true,
);

await assert.rejects(
  () => wallet.verifyShamirBackupShares(
    [walletShares[0], walletShares[2], walletShares[4]],
    'Incorrect backup password 2026',
  ),
);

const restoredWallet = new Wallet();
await restoredWallet.restoreShamirBackupShares(
  [walletShares[0], walletShares[2], walletShares[4]],
  backupPassphrase,
  wallet.address,
);

assert.equal(restoredWallet.mnemonic, phrase24);
assert.equal(restoredWallet.address, wallet.address);
assert.deepEqual(restoredWallet.secretKey, wallet.secretKey);

wallet.secretKey.fill(0);
restoredWallet.secretKey.fill(0);

console.log('SAQB2 tests passed:');
console.log('- all ten 3-of-5 combinations');
console.log('- 12-word and 24-word mnemonic recovery');
console.log('- optional BIP39 passphrase recovery');
console.log('- independently supplied CSM address binding');
console.log('- wrong password/address rejected');
console.log('- mixed backup generations rejected');
console.log('- insufficient and duplicate shares rejected');
console.log('- ciphertext tampering rejected');
console.log('- SDK Wallet backup/restore methods passed');
