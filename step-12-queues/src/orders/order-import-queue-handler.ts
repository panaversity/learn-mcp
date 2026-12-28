import { consumeOrderImportDeadLetter, consumeOrderImportMessage, type OrderImportConsumerContext } from "./order-import-consumer.js";

export const ORDER_IMPORT_QUEUE_NAME = "learn-mcp-step-12-order-imports" as const;
export const ORDER_IMPORT_QUEUE_DLQ_NAME = "learn-mcp-step-12-order-imports-dlq" as const;

export interface QueueMessageLike<Body = unknown> {
  readonly body: Body;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface QueueBatchLike<Body = unknown> {
  readonly queue?: string;
  readonly messages: readonly QueueMessageLike<Body>[];
}

export async function handleOrderImportQueueBatch(batch: QueueBatchLike<unknown>, context: OrderImportConsumerContext): Promise<void> {
  for (const message of batch.messages) {
    let result;
    try { result = await consumeOrderImportMessage(message.body, context); }
    catch { message.retry(); continue; }
    if (result.action === "retry") message.retry();
    else message.ack();
  }
}

export async function handleOrderImportDeadLetterBatch(
  batch: QueueBatchLike<unknown>,
  context: Omit<OrderImportConsumerContext, "writer">,
): Promise<void> {
  for (const message of batch.messages) {
    let result;
    try { result = await consumeOrderImportDeadLetter(message.body, context); }
    catch { message.retry(); continue; }
    if (result.action === "retry") message.retry();
    else message.ack();
  }
}
