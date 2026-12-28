// Step 15: publish events through a Cloudflare Queue (step 12 pattern) so a slow client never blocks `create_order`.
// At-least-once delivery: consumers MUST be idempotent (eventId dedup). Dead-letter queue for repeated failures (wrangler).
import type { EventQueueMessage } from "./events.js";

/** Producer boundary (injected; no hard Cloudflare binding in the event logic; testable). */
export interface EventQueue { send(message: EventQueueMessage): Promise<void>; }

/** Cloudflare Queue adapter. `queue` is `env.EVENT_QUEUE` (`Queues` producer binding).
 *  `send` returns whatever the platform resolves (e.g. `QueueSendResponse`); we await + discard it. */
export class CloudflareEventQueue implements EventQueue {
  constructor(private readonly queue: { send(message: EventQueueMessage): Promise<unknown> }) {}
  async send(message: EventQueueMessage): Promise<void> { await this.queue.send(message); }
}

/** In-memory queue for tests. */
export class RecordingEventQueue implements EventQueue {
  readonly messages: EventQueueMessage[] = [];
  async send(message: EventQueueMessage): Promise<void> { this.messages.push(message); }
}
