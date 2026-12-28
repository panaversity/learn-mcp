import type { OrderImportMessage } from "./order-import-message.js";

/** Producer boundary. Production adapters are injected; no Cloudflare binding is declared here. */
export interface OrderImportQueue {
  send(message: OrderImportMessage): Promise<void>;
}

/** Adapter shape for a Cloudflare Queue without assuming wrangler binding or local type generation. */
export class CloudflareOrderImportQueue implements OrderImportQueue {
  constructor(private readonly queue: { send(message: OrderImportMessage): Promise<unknown> }) {}

  async send(message: OrderImportMessage): Promise<void> {
    await this.queue.send(message);
  }
}
