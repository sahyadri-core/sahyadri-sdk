// Sahyadri JSON-RPC WebSocket client (browser + Node.js ESM).
const DEFAULT_WS_URL = 'ws://127.0.0.1:27110';

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class SahyadriClient {
  private ws: any = null;
  private connected = false;
  private requestId = 0;
  private pending = new Map<number, Pending>();

  constructor(private readonly url: string = DEFAULT_WS_URL) {}

  private rejectPending(error: Error): void {
    for (const [id, item] of this.pending) {
      clearTimeout(item.timer);
      item.reject(error);
      this.pending.delete(id);
    }
  }

  private async onMessage(input: any): Promise<void> {
    try {
      let raw = input && input.data !== undefined ? input.data : input;
      if (raw && typeof raw.text === 'function') raw = await raw.text();
      const text = typeof raw === 'string' ? raw : raw.toString();
      const msg = JSON.parse(text);
      const id = Number(msg.id);
      const item = this.pending.get(id);
      if (!item) return;

      clearTimeout(item.timer);
      this.pending.delete(id);

      if (msg.error) {
        item.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      } else if (Object.prototype.hasOwnProperty.call(msg, 'result')) {
        item.resolve(msg.result);
      } else {
        item.resolve(msg);
      }
    } catch {
      // Ignore unrelated or non-JSON frames.
    }
  }

  async connect(): Promise<void> {
    if (this.connected) return;

    let WebSocketCtor: any = (globalThis as any).WebSocket;
    if (!WebSocketCtor) {
      const mod: any = await import('ws');
      WebSocketCtor = mod.WebSocket ?? mod.default;
    }
    if (!WebSocketCtor) throw new Error('No WebSocket implementation available');

    const socket = new WebSocketCtor(this.url);
    this.ws = socket;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.close(); } catch {}
          reject(new Error(`WebSocket connection timeout: ${this.url}`));
        }
      }, 15000);

      const opened = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connected = true;
        resolve();
      };
      const failed = (event: any) => {
        const error = event instanceof Error
          ? event
          : new Error(event?.message ?? `WebSocket error: ${this.url}`);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
        this.connected = false;
        this.rejectPending(error);
      };
      const closed = () => {
        this.connected = false;
        this.rejectPending(new Error('WebSocket connection closed'));
      };

      if (typeof socket.addEventListener === 'function') {
        socket.addEventListener('open', opened);
        socket.addEventListener('error', failed);
        socket.addEventListener('close', closed);
        socket.addEventListener('message', (event: any) => void this.onMessage(event));
      } else {
        socket.on('open', opened);
        socket.on('error', failed);
        socket.on('close', closed);
        socket.on('message', (data: any) => void this.onMessage(data));
      }
    });
  }

  isConnected(): boolean {
    return this.connected;
  }

  async call(method: string, params: any = {}): Promise<any> {
    if (!this.ws || !this.connected) throw new Error('Not connected');

    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, 30000);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async getBalance(address: string): Promise<number> {
    const result = await this.call('getBalanceByAddress', { address });
    return Number.parseFloat(result?.balance ?? '0') / 1e8;
  }

  async getDaaScore(): Promise<bigint> {
    const result = await this.call('getDaaScore', {});
    return BigInt(result?.daa_score ?? result?.daaScore ?? 0);
  }

  disconnect(): void {
    this.connected = false;
    this.rejectPending(new Error('WebSocket disconnected'));
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }
}
