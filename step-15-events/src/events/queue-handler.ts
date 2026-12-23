// Step 15: Cloudflare Queues `queue()` consumer wiring for EVENT_QUEUE.
//
// Cloudflare Queues deliver AT LEAST ONCE. `consumeEventMessage` is idempotent
// (`events` insert ON CONFLICT (org_id,event_id) DO NOTHING; fan-out only on first insert),
// so redelivery is safe. Per-message ack/retry:
//   - schema-invalid / non-event poison message -> ack (never retry forever; unknown shapes are ignored)
//   - transient DB error                        -> retry (Cloudflare redelivers; after `max_retries`
//                                                   the platform moves the message to the EVENT_QUEUE dead-letter queue)
// Tenant safety lives in `consumeEventMessage` (envelope org re-check + same-company subscriber filter +
// current membership re-check right before each webhook send). NOTHING here trusts queue payload authority.
import type { EventConsumerContext } from "./consumer.js";
import { consumeEventDeadLetter, consumeEventMessage, parseEventQueueMessage } from "./consumer.js";

/** Binding name for the EVENT_QUEUE producer + consumer (wrangler `queues`, env.EVENT_QUEUE). */
export const EVENT_QUEUE_BINDING = "EVENT_QUEUE" as const;
/** Conventional queue + dead-letter queue names (repo pattern `learn-mcp-step-NN-*`; created in Cloudflare). */
export const EVENT_QUEUE_NAME = "learn-mcp-step-15-events" as const;
export const EVENT_QUEUE_DLQ_NAME = "learn-mcp-step-15-events-dlq" as const;

/** Minimal structural shape of a Cloudflare `Message` (body + ack/retry); no platform type required. */
export interface QueueMessageLike<Body = unknown> {
  readonly id?: string;
  readonly body: Body;
  readonly attempts?: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

/** Minimal structural shape of a Cloudflare `MessageBatch`. */
export interface QueueBatchLike<Body = unknown> {
  readonly queue?: string;
  readonly messages: readonly QueueMessageLike<Body>[];
}

/**
 * Consume one EVENT_QUEUE batch. Per message: validate -> consume idempotently -> ack; transient throw -> retry.
 * Never throws for a single bad message; a transient store error on one message retries only that message.
 */
export async function handleEventQueueBatch(batch: QueueBatchLike<unknown>, ctx: EventConsumerContext): Promise<void> {
  for (const message of batch.messages) {
    let parsed;
    try {
      parsed = parseEventQueueMessage(message.body);
    } catch {
      parsed = null; // defensive; parseEventQueueMessage already returns null, never throws
    }
    if (!parsed) {
      // Poison / unknown message kind: ack so it is not retried into the dead-letter queue pointlessly.
      message.ack();
      continue;
    }
    try {
      await consumeEventMessage(parsed, ctx);
      message.ack();
    } catch {
      // Transient (DB unreachable, etc.): retry -> Cloudflare redelivers -> idempotent; sustained failure -> EVENT_QUEUE DLQ.
      // No payload, no connection string, no row data in any log.
      message.retry();
    }
  }
}

/** Consume one EVENT_QUEUE dead-letter batch. Same idempotent `consumeEventDeadLetter`; poison acked; transient retried. */
export async function handleEventDeadLetterBatch(batch: QueueBatchLike<unknown>, ctx: EventConsumerContext): Promise<void> {
  for (const message of batch.messages) {
    let parsed;
    try { parsed = parseEventQueueMessage(message.body); } catch { parsed = null; }
    if (!parsed) { message.ack(); continue; }
    try {
      await consumeEventDeadLetter(parsed, ctx);
      message.ack();
    } catch {
      message.retry(); // transient; idempotent; sustained failure remains recoverable (events_outbox re-drain / cursor replay)
    }
  }
}
