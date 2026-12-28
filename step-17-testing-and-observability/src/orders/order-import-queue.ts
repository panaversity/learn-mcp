import type { OrderImportMessage } from "./order-import-message.js";
import { withSpan } from "../observability/observability.js";

/** Producer boundary. Production adapters are injected; no Cloudflare binding is declared here. */
export interface OrderImportQueue {
  send(message: OrderImportMessage): Promise<void>;
}

/** Adapter shape for a Cloudflare Queue without assuming wrangler binding or local type generation. */
export class CloudflareOrderImportQueue implements OrderImportQueue {
  constructor(private readonly queue: { send(message: OrderImportMessage): Promise<void> }, private readonly queueName = "order-import") {}

  async send(message: OrderImportMessage): Promise<void> {
    // Step 17: custom span around queue publish; message body is never logged.
    await withSpan("queue.send", { queue: this.queueName }, async () => { await this.queue.send(message); });
  }
}
