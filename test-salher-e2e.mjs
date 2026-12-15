import assert from 'node:assert/strict';

import {
  SALHER_TX_MAGIC,
  addressToDid,
  buildSalherTransaction,
  bytesToHex,
  computeSalherSigningBytes,
  decodeSignaturelessAddress,
  didStarkChallengeHash,
  mnemonicToSalherSecret32,
  proveDidSalherOperation,
  secretKeyToAddress,
  verifySalher,
} from './dist/index.mjs';

const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const senderSk = mnemonicToSalherSecret32(phrase, 'TREZOR', 0);
const recipientSk = mnemonicToSalherSecret32(phrase, 'TREZOR', 1);

const sender = await secretKeyToAddress(senderSk, 'csm');
const recipient = await secretKeyToAddress(recipientSk, 'csm');
assert.ok(sender.address.startsWith('csm1'));
assert.notEqual(sender.address, recipient.address);

// 1. Build SALHER_TX at epoch 0, out-of-order slot 5 (stateIndex = 5, 2338 B payload)
const tx0 = await buildSalherTransaction({
  secretKey: senderSk,
  senderAddress: sender.address,
  recipientAddress: recipient.address,
  amount: 50_000_000n,
  fee: 1_000n,
  stateIndex: 5n,
  currentDaaScore: 1_000n,
  networkDomain: 'sahyadri-mainnet',
});

assert.deepEqual(tx0.slice(0, 9), SALHER_TX_MAGIC);
const authLen0 = new DataView(tx0.buffer, tx0.byteOffset).getUint32(107, true);
assert.equal(authLen0, 2338);
assert.equal(tx0.length, 111 + 2338);

const signingBytes0 = computeSalherSigningBytes(
  {
    version: 1,
    senderAddr: decodeSignaturelessAddress(sender.address).rawAddress,
    recipientAddr: decodeSignaturelessAddress(recipient.address).rawAddress,
    amount: 50_000_000n,
    fee: 1_000n,
    stateIndex: 5n,
    expiryDaaScore: 1_090n,
  },
  'sahyadri-mainnet',
);

const ok0 = await verifySalher({
  senderAddrHex: sender.rawAddressHex,
  signingBytesHex: bytesToHex(signingBytes0),
  proofHex: bytesToHex(tx0.slice(111)),
  stateIndex: 5n,
  networkDomain: 'sahyadri-mainnet',
  actionDomain: 'payment',
});
assert.equal(ok0, true, 'SALHER_TX epoch 0 slot 5 must verify');

// Tampering 1 byte of signing body must fail verification
const tamperedSigning = new Uint8Array(signingBytes0);
tamperedSigning[tamperedSigning.length - 1] ^= 0x01;
const bad0 = await verifySalher({
  senderAddrHex: sender.rawAddressHex,
  signingBytesHex: bytesToHex(tamperedSigning),
  proofHex: bytesToHex(tx0.slice(111)),
  stateIndex: 5n,
  networkDomain: 'sahyadri-mainnet',
  actionDomain: 'payment',
});
assert.equal(bad0, false, 'Tampered SALHER_TX must fail verification');

// 2. Build SALHER_TX at epoch 1, slot 0 (stateIndex = 16, 2322 B steady-state payload)
const tx1 = await buildSalherTransaction({
  secretKey: senderSk,
  senderAddress: sender.address,
  recipientAddress: recipient.address,
  amount: 25_000_000n,
  fee: 1_000n,
  stateIndex: 16n,
  currentDaaScore: 1_010n,
  networkDomain: 'sahyadri-mainnet',
});
const authLen1 = new DataView(tx1.buffer, tx1.byteOffset).getUint32(107, true);
assert.equal(authLen1, 2322);
assert.equal(tx1.length, 111 + 2322);

// 3. Web5 DID create (version=1 -> epoch 0 slot 0) SALHER proof + verification
const did = addressToDid(sender.address);
const doc = JSON.stringify({ service: 'https://sahyadri.io' });
const didProof = await proveDidSalherOperation({
  secretKey: senderSk,
  csmAddress: sender.address,
  opTag: 'did:create',
  did,
  document: doc,
  version: 1,
  timestamp: 1_765_000_000,
});
const didChallenge = bytesToHex(
  didStarkChallengeHash('did:create', did, sender.address, doc, 1, 1_765_000_000),
);
const didOk = await verifySalher({
  senderAddrHex: sender.rawAddressHex,
  signingBytesHex: didChallenge,
  proofHex: didProof.proofHex,
  stateIndex: 0n,
  networkDomain: 'csm',
  actionDomain: 'did',
});
assert.equal(didOk, true, 'Web5 DID SALHER create proof must verify');

senderSk.fill(0);
recipientSk.fill(0);
console.log('SALHER Epoch Merkle Window SDK E2E tests passed (epoch 0 slot 5, epoch 1 slot 0, tamper reject, Web5 DID).');
