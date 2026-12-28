import { describe, expect, it, vi } from "vitest";
import { handleWorkerQueueBatch, type QueueBatchLike, type QueueMessageLike } from "../src/queue-handler.js";

function batch(queue: string) {
  const ack = vi.fn(); const retry = vi.fn();
  const message: QueueMessageLike = { body: { sample: true }, ack, retry };
  const value: QueueBatchLike = { queue, messages: [message] };
  return { value, ack, retry };
}

describe("Cloudflare queue routing", () => {
  it("acks a successfully consumed order import", async () => {
    const item = batch("learn-mcp-step-18-order-imports");
    const orderImport = vi.fn(async () => ({ action: "ack" as const }));
    await handleWorkerQueueBatch(item.value, { orderImport, event: vi.fn(async () => {}) });
    expect(orderImport).toHaveBeenCalledWith(item.value.messages[0].body, false);
    expect(item.ack).toHaveBeenCalledOnce();
    expect(item.retry).not.toHaveBeenCalled();
  });

  it("routes order dead letters separately and retries transient consumer outcomes", async () => {
    const item = batch("learn-mcp-step-18-order-imports-dlq");
    const orderImport = vi.fn(async (_body, deadLetter) => ({ action: deadLetter ? "retry" as const : "ack" as const }));
    await handleWorkerQueueBatch(item.value, { orderImport, event: vi.fn(async () => {}) });
    expect(orderImport).toHaveBeenCalledWith(item.value.messages[0].body, true);
    expect(item.retry).toHaveBeenCalledOnce();
    expect(item.ack).not.toHaveBeenCalled();
  });

  it("acks successful event handling and retries a failed event handler", async () => {
    const success = batch("learn-mcp-step-18-events");
    await handleWorkerQueueBatch(success.value, { orderImport: vi.fn(), event: vi.fn(async () => {}) });
    expect(success.ack).toHaveBeenCalledOnce();
    const failure = batch("learn-mcp-step-18-events");
    await handleWorkerQueueBatch(failure.value, { orderImport: vi.fn(), event: vi.fn(async () => { throw new Error("transient"); }) });
    expect(failure.retry).toHaveBeenCalledOnce();
  });

  it("does not silently acknowledge an unknown queue", async () => {
    const item = batch("unknown-queue");
    await handleWorkerQueueBatch(item.value, { orderImport: vi.fn(), event: vi.fn(async () => {}) });
    expect(item.retry).toHaveBeenCalledOnce();
  });
});
