import { bytesToHex, secretKeyToAddress } from '../address';
import { buildFlashTransactionHex } from '../flash-tx';
import { generateMnemonic, mnemonicToSecretKey64 } from '../mnemonic';
import { RpcClient } from '../rpc/client';

export class Wallet {
  private rpc: RpcClient;
  public secretKey: Uint8Array = new Uint8Array(64);
  public secretKeyHex: string = '';
  public address: string = '';
  public rawAddressHex: string = '';
  public mnemonic: string = '';
  public balance: number = 0;

  constructor(rpcUrl: string = 'ws://127.0.0.1:27112') {
    this.rpc = new RpcClient(rpcUrl);
  }

  async connect(): Promise<void> {
    await this.rpc.connect();
  }

  async create(
    strength: 128 | 256 = 128,
    prefix: 'csm' | 'csmtest' = 'csm',
  ): Promise<{ mnemonic: string; address: string; secretKeyHex: string }> {
    this.mnemonic = generateMnemonic(strength);
    this.secretKey = mnemonicToSecretKey64(this.mnemonic);
    this.secretKeyHex = bytesToHex(this.secretKey);
    const derived = await secretKeyToAddress(this.secretKey, prefix);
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
    prefix: 'csm' | 'csmtest' = 'csm',
  ): Promise<string> {
    const derived = await secretKeyToAddress(secretKeyHex, prefix);
    this.secretKeyHex = secretKeyHex.trim();
    this.address = derived.address;
    this.rawAddressHex = derived.rawAddressHex;
    return this.address;
  }

  async getBalance(): Promise<number> {
    this.balance = await this.rpc.getBalance(this.address);
    return this.balance;
  }

  async sendFlash(toAddress: string, amountKana: bigint, feeKana: bigint = 1000n): Promise<string> {
    const daaRes = await this.rpc.call('getDaaScore', {});
    const currentDaa = BigInt(daaRes?.daa_score ?? 0);
    const flashHex = await buildFlashTransactionHex({
      secretKey: this.secretKeyHex,
      senderAddress: this.address,
      recipientAddress: toAddress,
      amount: amountKana,
      fee: feeKana,
      currentDaaScore: currentDaa,
    });
    const res = await this.rpc.call('submitFlashTransaction', { flash_hex: flashHex });
    return res?.transaction_id || '';
  }
}
