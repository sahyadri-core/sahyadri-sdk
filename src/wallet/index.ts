import { bytesToHex, hexToBytes, secretKeyToAddress } from '../address';
import {
  addressPrefixForNetworkDomain,
  buildSalherTransactionHex,
  type SahyadriAddressPrefix,
} from '../salher-tx';
import { DidClient } from '../did';
import {
  generateMnemonic,
  mnemonicToSalherSecret32,
  mnemonicToEntropy,
  entropyToMnemonic,
} from '../mnemonic';
import { RpcClient } from '../rpc/client';
import {
  createShamirBackupShares as makeShamirBackupShares,
  restoreShamirBackupShares as recoverShamirBackupShares,
} from './shamir-backup';

export class Wallet {
  private rpc: RpcClient;
  private bip39Passphrase: string = '';
  public secretKey: Uint8Array = new Uint8Array(32);
  public secretKeyHex: string = '';
  public address: string = '';
  public rawAddressHex: string = '';
  public mnemonic: string = '';
  public balance: number = 0;
  /** Exact consensus NetworkId domain, e.g. sahyadri-mainnet or sahyadri-testnet-21. */
  public readonly networkDomain: string;

  constructor(
    rpcUrl: string = 'ws://127.0.0.1:27112',
    networkDomain: string = 'sahyadri-mainnet',
  ) {
    this.rpc = new RpcClient(rpcUrl);
    // Validate the domain immediately instead of waiting until the first send.
    addressPrefixForNetworkDomain(networkDomain);
    this.networkDomain = networkDomain;
  }

  async connect(): Promise<void> {
    await this.rpc.connect();
  }

  async disconnect(): Promise<void> {
    await this.rpc.close();
  }

  async create(
    strength: 128 | 256,
    prefix?: SahyadriAddressPrefix,
    bip39Passphrase: string = '',
  ): Promise<{ mnemonic: string; address: string; secretKeyHex: string }> {
    const expectedPrefix = addressPrefixForNetworkDomain(this.networkDomain);
    if (prefix !== undefined && prefix !== expectedPrefix) {
      throw new Error(
        `Address prefix ${prefix} does not match wallet network ${this.networkDomain} (${expectedPrefix})`,
      );
    }

    if (strength !== 128 && strength !== 256) {
      throw new Error('Choose BIP39 strength explicitly: 128 (12 words) or 256 (24 words)');
    }
    if (typeof bip39Passphrase !== 'string') {
      throw new Error('BIP39 passphrase must be a string');
    }
    this.bip39Passphrase = bip39Passphrase;
    this.mnemonic = generateMnemonic(strength);
    this.secretKey = mnemonicToSalherSecret32(this.mnemonic, bip39Passphrase);
    this.secretKeyHex = bytesToHex(this.secretKey);
    const derived = await secretKeyToAddress(this.secretKey, expectedPrefix);
    this.address = derived.address;
    this.rawAddressHex = derived.rawAddressHex;
    return {
      mnemonic: this.mnemonic,
      address: this.address,
      secretKeyHex: this.secretKeyHex,
    };
  }

  async importSecretKey(
    secretKeyHex: string,
    prefix?: SahyadriAddressPrefix,
  ): Promise<string> {
    const expectedPrefix = addressPrefixForNetworkDomain(this.networkDomain);
    if (prefix !== undefined && prefix !== expectedPrefix) {
      throw new Error(
        `Address prefix ${prefix} does not match wallet network ${this.networkDomain} (${expectedPrefix})`,
      );
    }

    const cleanKey = secretKeyHex.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(cleanKey)) {
      throw new Error('SALHER master secret must be exactly 32 bytes (64 hexadecimal characters)');
    }

    const derived = await secretKeyToAddress(cleanKey, expectedPrefix);
    this.secretKey.fill(0);
    this.secretKeyHex = cleanKey.toLowerCase();
    this.secretKey = hexToBytes(cleanKey);
    this.address = derived.address;
    this.rawAddressHex = derived.rawAddressHex;
    this.mnemonic = '';
    this.bip39Passphrase = '';
    return this.address;
  }


  /**
   * Import any valid English BIP39 12/15/18/21/24-word phrase.
   * The same BIP39 seed can later be used for other chain derivation branches.
   */
  async importMnemonic(
    mnemonic: string,
    bip39Passphrase: string = '',
    prefix?: SahyadriAddressPrefix,
  ): Promise<string> {
    const expectedPrefix = addressPrefixForNetworkDomain(this.networkDomain);
    if (prefix !== undefined && prefix !== expectedPrefix) {
      throw new Error(
        `Address prefix ${prefix} does not match wallet network ${this.networkDomain} (${expectedPrefix})`,
      );
    }

    // Decode and re-encode to canonicalize whitespace, casing and checksum.
    const canonicalMnemonic = entropyToMnemonic(mnemonicToEntropy(mnemonic));
    const secretKey = mnemonicToSalherSecret32(canonicalMnemonic, bip39Passphrase);
    const derived = await secretKeyToAddress(secretKey, expectedPrefix);

    this.secretKey.fill(0);
    this.secretKey = secretKey;
    this.secretKeyHex = bytesToHex(secretKey);
    this.mnemonic = canonicalMnemonic;
    this.bip39Passphrase = bip39Passphrase;
    this.address = derived.address;
    this.rawAddressHex = derived.rawAddressHex;

    return this.address;
  }

  /**
   * Create a DID client bound to this wallet's signatureless identity.
   * The wallet must be created/imported before calling this method.
   */
  getDidClient(): DidClient {
    if (!this.secretKeyHex || !this.address) {
      throw new Error('Initialize the wallet before requesting its DID client');
    }
    return new DidClient(this.rpc, this.secretKeyHex, this.address);
  }

  async getBalance(): Promise<number> {
    this.balance = await this.rpc.getBalance(this.address);
    return this.balance;
  }

  async getSalherAccountState(): Promise<{
    balance: bigint;
    salherIndex: bigint;
    salherCommitment: string | null;
    salherUsedBitmap: bigint;
    nextFreeStateIndex: bigint;
  }> {
    if (!this.address) {
      throw new Error('Wallet is not initialized.');
    }
    const res = await this.rpc.call('getAccountProof', { address: this.address });
    const state = res?.proof?.state ?? res?.state ?? null;
    if (!state) {
      return {
        balance: 0n,
        salherIndex: 0n,
        salherCommitment: null,
        salherUsedBitmap: 0n,
        nextFreeStateIndex: 0n,
      };
    }
    const balance = BigInt(state.balance ?? 0);
    const salherIndex = BigInt(state.salherIndex ?? state.salher_index ?? 0);
    const salherCommitment =
      typeof (state.salherCommitment ?? state.salher_commitment) === 'string'
        ? (state.salherCommitment ?? state.salher_commitment)
        : null;
    const salherUsedBitmap = BigInt(state.salherUsedBitmap ?? state.salher_used_bitmap ?? 0);

    const EPOCH_SLOTS = 16n;
    const freeMask = (~salherUsedBitmap) & 0xffffn;
    let freeSlot = 0n;
    for (let i = 0n; i < EPOCH_SLOTS; i++) {
      if (((freeMask >> i) & 1n) === 1n) {
        freeSlot = i;
        break;
      }
    }
    const nextFreeStateIndex = salherIndex * EPOCH_SLOTS + freeSlot;

    return { balance, salherIndex, salherCommitment, salherUsedBitmap, nextFreeStateIndex };
  }

  async sendSalher(
    toAddress: string,
    amountKana: bigint,
    feeKana: bigint = 1000n,
    explicitStateIndex?: bigint,
  ): Promise<string> {
    if (!this.secretKeyHex || !this.address) {
      throw new Error('Wallet is not initialized. Create or import a SALHER account first.');
    }

    const daaRes = await this.rpc.call('getDaaScore', {});
    const daaRaw = daaRes?.daa_score ?? daaRes?.daaScore;

    if (daaRaw === undefined || daaRaw === null) {
      throw new Error(`getDaaScore did not return daa_score: ${JSON.stringify(daaRes)}`);
    }

    let currentDaa: bigint;
    try {
      currentDaa = BigInt(daaRaw);
    } catch {
      throw new Error(`Node returned an invalid DAA score: ${String(daaRaw)}`);
    }

    const stateIndex =
      explicitStateIndex !== undefined
        ? explicitStateIndex
        : (await this.getSalherAccountState()).nextFreeStateIndex;

    const flashHex = await buildSalherTransactionHex({
      secretKey: this.secretKeyHex,
      senderAddress: this.address,
      recipientAddress: toAddress,
      amount: amountKana,
      fee: feeKana,
      stateIndex,
      currentDaaScore: currentDaa,
      networkDomain: this.networkDomain,
    });

    const res = await this.rpc.call('submitSalherTransaction', { salher_hex: flashHex });

    if (res?.error) {
      const detail = typeof res.error === 'string' ? res.error : JSON.stringify(res.error);
      throw new Error(`SALHER_TX rejected by node: ${detail}`);
    }

    const transactionId = res?.transaction_id ?? res?.transactionId;
    if (typeof transactionId !== 'string' || transactionId.length === 0) {
      throw new Error(`SALHER_TX submit returned no transaction ID: ${JSON.stringify(res)}`);
    }

    return transactionId;
  }

  /** Alias for sendSalher. */
  async sendFlash(
    toAddress: string,
    amountKana: bigint,
    feeKana: bigint = 1000n,
    explicitStateIndex?: bigint,
  ): Promise<string> {
    return this.sendSalher(toAddress, amountKana, feeKana, explicitStateIndex);
  }

  /**
   * Create SAQB2 shares from the original BIP39 mnemonic entropy.
   * Any threshold shares restore the original mnemonic and BIP39 passphrase.
   */
  async createShamirBackupShares(options: {
    backupPassphrase: string;
    threshold?: number;
    totalShares?: number;
  }): Promise<string[]> {
    if (!this.mnemonic || !this.secretKeyHex || !this.address) {
      throw new Error(
        'SAQB2 requires a mnemonic-backed wallet; raw-key-only wallets cannot restore the original mnemonic',
      );
    }

    const prefix = addressPrefixForNetworkDomain(this.networkDomain);
    const checkKey = mnemonicToSalherSecret32(
      this.mnemonic,
      this.bip39Passphrase,
    );

    try {
      const derived = await secretKeyToAddress(checkKey, prefix);

      if (
        derived.address !== this.address ||
        derived.rawAddressHex.toLowerCase() !== this.rawAddressHex.toLowerCase() ||
        bytesToHex(checkKey) !== this.secretKeyHex
      ) {
        throw new Error(
          'Wallet mnemonic does not match the active SALHER master secret and address',
        );
      }
    } finally {
      checkKey.fill(0);
    }

    return makeShamirBackupShares(this.mnemonic, {
      backupPassphrase: options.backupPassphrase,
      bip39Passphrase: this.bip39Passphrase,
      expectedAddress: this.address,
      threshold: options.threshold ?? 3,
      totalShares: options.totalShares ?? 5,
    });
  }

  /**
   * Restore the original BIP39 mnemonic, its optional passphrase and CSM key.
   * expectedAddress must be obtained independently from the wallet owner.
   */
  /**
   * Verify that exported/re-imported SAQB2 shares recover this exact wallet.
   * Does not replace or mutate the currently active wallet.
   */
  async verifyShamirBackupShares(
    shares: readonly string[],
    backupPassphrase: string,
  ): Promise<boolean> {
    if (!this.mnemonic || !this.secretKeyHex || !this.address) {
      throw new Error(
        'Initialize a mnemonic-backed wallet before verifying Shamir backup',
      );
    }

    const recovered = await recoverShamirBackupShares(
      shares,
      backupPassphrase,
      this.address,
    );

    try {
      if (
        recovered.mnemonic !== this.mnemonic ||
        recovered.bip39Passphrase !== this.bip39Passphrase ||
        recovered.address !== this.address ||
        recovered.rawAddressHex.toLowerCase() !== this.rawAddressHex.toLowerCase() ||
        bytesToHex(recovered.secretKey) !== this.secretKeyHex
      ) {
        throw new Error(
          'Recovery shares do not restore the currently active wallet',
        );
      }

      return true;
    } finally {
      recovered.secretKey.fill(0);
    }
  }

  async restoreShamirBackupShares(
    shares: readonly string[],
    backupPassphrase: string,
    expectedAddress: string,
  ): Promise<string> {
    const prefix = addressPrefixForNetworkDomain(this.networkDomain);

    // Validate the supplied network before doing the expensive KDF.
    if (
      typeof expectedAddress !== 'string' ||
      !expectedAddress.toLowerCase().startsWith(prefix + '1')
    ) {
      throw new Error(
        `Expected address must belong to the ${prefix} network`,
      );
    }

    const recovered = await recoverShamirBackupShares(
      shares,
      backupPassphrase,
      expectedAddress,
    );

    this.secretKey.fill(0);
    this.secretKey = recovered.secretKey;
    this.secretKeyHex = bytesToHex(recovered.secretKey);
    this.address = recovered.address;
    this.rawAddressHex = recovered.rawAddressHex;
    this.mnemonic = recovered.mnemonic;
    this.bip39Passphrase = recovered.bip39Passphrase;

    return this.address;
  }

}


export {
  createShamirBackupShares,
  restoreShamirBackupShares,
} from './shamir-backup';

export type {
  CreateShamirBackupSharesOptions,
  RecoveredShamirWallet,
  ShamirAddressPrefix,
} from './shamir-backup';
