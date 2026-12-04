import type { ImportMessage, ImportQueue } from "../src/imports";

/**
 * A stand-in for the `order-imports` queue binding.
 *
 * The tools only need to hand messages over; nothing here talks to Cloudflare.
 * Tests use `messages` to check what would have been queued, and the consumer
 * tests call `processImportMessage` directly with the message they built.
 */
export function memoryQueue(): ImportQueue & { messages: ImportMessage[] } {
  const messages: ImportMessage[] = [];

  return {
    messages,
    async sendBatch(batch) {
      for (const message of batch) messages.push(message.body);
    },
  };
}
