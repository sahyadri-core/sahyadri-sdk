// Sahyadri JSON-RPC WebSocket client.
// Uses the browser's native WebSocket when present, and the `ws` package in Node.js.

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

export class RpcClient {
  private url: string;
  private ws: any = null;
  private connected = false;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  constructor(url: string = 'ws://127.0.0.1:27110') {
    this.url = url;
  }

  private rejectAllPending(reason: Error): void {
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timeout);
      pending.reject(reason);
      this.pending.delete(id);
    }
  }

  private decodeFrame(raw: any): string {
    if (typeof raw === 'string') return raw;

    if (raw instanceof ArrayBuffer) {
      return new TextDecoder().decode(new Uint8Array(raw));
    }

    if (ArrayBuffer.isView(raw)) {
      return new TextDecoder().decode(
        new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      );
    }

    if (raw && typeof raw.toString === 'function') {
      return raw.toString();
    }

    return String(raw);
  }

  private handleMessage(eventOrData: any): void {
    try {
      const raw = eventOrData && 'data' in Object(eventOrData)
        ? eventOrData.data
        : eventOrData;

      const data = JSON.parse(this.decodeFrame(raw));
      const id = Number(data?.id);
      const pending = this.pending.get(id);

      if (!pending) return;

      clearTimeout(pending.timeout);
      this.pending.delete(id);

      if (data.error) {
        const message = data.error.message ?? JSON.stringify(data.error);
        pending.reject(new Error(`RPC ${message}`));
        return;
      }

      if (Object.prototype.hasOwnProperty.call(data, 'result')) {
        pending.resolve(data.result);
      } else {
        pending.resolve(data);
      }
    } catch (error) {
      // Ignore unrelated/non-JSON WebSocket frames. The matching request
      // will fail with its normal timeout rather than corrupting other calls.
    }
  }

  async connect(): Promise<void> {
    if (this.connected && this.ws) return;

    let WebSocketCtor: any = (globalThis as any).WebSocket;

    if (!WebSocketCtor) {
      try {
        const wsModule: any = await import('ws');
        WebSocketCtor = wsModule.WebSocket ?? wsModule.default;
      } catch (error) {
        throw new Error(
          `WebSocket is unavailable. Install the SDK dependency "ws". ${String(error)}`,
        );
      }
    }

    if (!WebSocketCtor) {
      throw new Error('No usable WebSocket implementation was found');
    }

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocketCtor(this.url);
      this.ws = socket;

      let settled = false;

      const cleanupConnectTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.close(); } catch {}
          reject(new Error(`WebSocket connection timed out: ${this.url}`));
        }
      }, 15000);

      const onOpen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(cleanupConnectTimeout);
        this.connected = true;
        resolve();
      };

      const onError = (event: any) => {
        const error = new Error(
          `WebSocket connection error: ${event?.message ?? this.url}`,
        );
        if (!settled) {
          settled = true;
          clearTimeout(cleanupConnectTimeout);
          reject(error);
        }
        this.rejectAllPending(error);
      };

      const onClose = () => {
        this.connected = false;
        this.rejectAllPending(new Error('WebSocket connection closed'));
      };

      if (typeof socket.addEventListener === 'function') {
        socket.addEventListener('open', onOpen);
        socket.addEventListener('error', onError);
        socket.addEventListener('close', onClose);
        socket.addEventListener('message', (event: any) => this.handleMessage(event));
      } else if (typeof socket.on === 'function') {
        socket.on('open', onOpen);
        socket.on('error', onError);
        socket.on('close', onClose);
        socket.on('message', (data: any) => this.handleMessage(data));
      } else {
        clearTimeout(cleanupConnectTimeout);
        reject(new Error('WebSocket implementation does not expose event handlers'));
      }
    });
  }

  isConnected(): boolean {
    return this.connected;
  }

  async call(method: string, params: any = {}): Promise<any> {
    if (!this.ws || !this.connected) {
      throw new Error('RPC client is not connected. Call connect() first.');
    }

    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC request timed out: ${method}`));
      }, 30000);

      this.pending.set(id, { resolve, reject, timeout });

      try {
        this.ws.send(payload);
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async getBalance(address: string): Promise<number> {
    const result = await this.call('getBalanceByAddress', { address });
    const value = result?.balance ?? 0;
    const balance = Number(value);

    if (!Number.isFinite(balance) || balance < 0) {
      throw new Error(`Node returned an invalid balance: ${String(value)}`);
    }

    return balance;
  }

  async submitTransaction(payloadHex: string): Promise<string> {
    const result = await this.call('submitAccountTransaction', {
      payload_hex: payloadHex,
    });

    if (result?.error) {
      throw new Error(`Transaction rejected: ${String(result.error)}`);
    }

    const id = result?.transactionId ?? result?.transaction_id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('Transaction submission returned no transaction ID');
    }

    return id;
  }

  async close(): Promise<void> {
    this.connected = false;
    this.rejectAllPending(new Error('RPC client closed'));

    if (this.ws) {
      try { this.ws.close(); } catch {}
    }

    this.ws = null;
  }
}
