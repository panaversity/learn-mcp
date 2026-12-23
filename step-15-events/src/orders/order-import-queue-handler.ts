// Step 15: Cloudflare Queues `queue()` consumer wiring for ORDER_IMPORT_QUEUE (and its dead-letter queue).
//
// The tenant-safe core lives in `order-import-consumer.ts` (message re-validation, tenant re-check, current
// membership re-check before EVERY write, idempotent `writeOnce`, permanent vs transient split, bounded
// safe reasons). This file only maps `OrderImportConsumerResult` to Cloudflare `ack`/`retry` per message.
// Wired in `src/index.ts`: producer binding ORDER_IMPORT_QUEUE, consumer + DLQ in wrangler.jsonc, concrete
// `PostgresOrderImportStore` (migration 0011) + `PostgresOrderWriter` over the existing orders tables.
import type { QueueBatchLike } from "../events/queue-handler.js";
import { consumeOrderImportDeadLetter, consumeOrderImportMessage, type OrderImportConsumerContext } from "./order-import-consumer.js";

/** Binding name for the ORDER_IMPORT_QUEUE producer + consumer (wrangler `queues`, env.ORDER_IMPORT_QUEUE). */
export const ORDER_IMPORT_QUEUE_BINDING = "ORDER_IMPORT_QUEUE" as const;
/** Conventional queue + dead-letter queue names (repo pattern; created in Cloudflare). */
export const ORDER_IMPORT_QUEUE_NAME = "learn-mcp-step-15-order-imports" as const;
export const ORDER_IMPORT_QUEUE_DLQ_NAME = "learn-mcp-step-15-order-imports-dlq" as const;

/**
 * Consume one ORDER_IMPORT_QUEUE batch. `action: "retry"` -> `message.retry()`; `"ack"` -> `message.ack()`.
 * Permanent failures are recorded by the core and acked; invalid messages are acked; sustained retry -> ORDER_IMPORT_QUEUE DLQ,
 * which `handleOrderImportDeadLetterBatch` drains.
 */
export async function handleOrderImportQueueBatch(batch: QueueBatchLike<unknown>, ctx: OrderImportConsumerContext): Promise<void> {
  for (const message of batch.messages) {
    let result;
    try {
      result = await consumeOrderImportMessage(message.body, ctx);
    } catch {
      // Core returns retry rather than throwing; any unexpected transient error retries this message only.
      message.retry();
      continue;
    }
    if (result.action === "retry") message.retry();
    else message.ack();
  }
}

/** Consume ORDER_IMPORT_QUEUE dead-letter batch: record rows failed once (transient=false), then ack. */
export async function handleOrderImportDeadLetterBatch(batch: QueueBatchLike<unknown>, ctx: Omit<OrderImportConsumerContext, "writer">): Promise<void> {
  for (const message of batch.messages) {
    let result;
    try {
      result = await consumeOrderImportDeadLetter(message.body, ctx);
    } catch {
      message.retry(); // transient store error while recording dead-letter; retry DLQ delivery
      continue;
    }
    if (result.action === "retry") message.retry();
    else message.ack();
  }
}
