export interface QueueMessageLike {
  readonly body: unknown;
  ack(): void;
  retry(): void;
}
export interface QueueBatchLike {
  readonly queue: string;
  readonly messages: readonly QueueMessageLike[];
}
export interface QueueBatchHandlers {
  orderImport(body: unknown, deadLetter: boolean): Promise<{ action: "ack" | "retry" }>;
  event(body: unknown): Promise<void>;
}

/** Routes only known queue families; failed handlers are retried and malformed records stay with their handler. */
export async function handleWorkerQueueBatch(batch: QueueBatchLike, handlers: QueueBatchHandlers): Promise<void> {
  for (const message of batch.messages) {
    try {
      if (batch.queue.includes("order-imports")) {
        const result = await handlers.orderImport(message.body, batch.queue.endsWith("-dlq"));
        if (result.action === "ack") message.ack(); else message.retry();
      } else if (batch.queue.includes("events")) {
        await handlers.event(message.body);
        message.ack();
      } else {
        message.retry();
      }
    } catch {
      message.retry();
    }
  }
}
