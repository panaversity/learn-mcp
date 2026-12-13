import { describe, expect, it } from "vitest";
import type { OrderImportConsumerContext } from "../src/orders/order-import-consumer.js";
import type { OrderImportMessage } from "../src/orders/order-import-message.js";
import type { OrderImportStore, OrderWriter } from "../src/orders/order-import-store.js";
import type { TxQueryable } from "../src/sales/db.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import { handleOrderImportDeadLetterBatch, handleOrderImportQueueBatch, type QueueMessageLike } from "../src/orders/order-import-queue-handler.js";

const tenant: TenantContext = { orgId: "org-1", userId: "user-1", role: "admin", tier: "shared" };
const message: OrderImportMessage = { kind: "stockroom.order-import", version: 1, orgId: "org-1", userId: "user-1", requestId: "req-1", importId: "imp-1", batchNumber: 1, rows: [{ rowNumber: 1, customerId: "c1", productId: "p1", quantity: 1 }] };

class FakeMessage<T> implements QueueMessageLike<T> {
  acked = false; retried = false;
  constructor(readonly body: T) {}
  ack() { this.acked = true; }
  retry() { this.retried = true; }
}

const store: OrderImportStore = {
  async createImport() {}, async recordInvalidRow() {}, async assertImportBelongsToTenant() {},
  async refuseImport() {}, async recordRowSucceeded() {}, async recordRowFailed() {}, async getStatus() { return null; },
};
const writer: OrderWriter = { async writeOnce() {} };
const router = { async forTenant<T>(_tenant: TenantContext, fn: (db: TxQueryable) => Promise<T>) { return fn({ async query() { return { rows: [] }; } }); } };
const context: OrderImportConsumerContext = { membershipChecker: async () => ({ id: "m1", organizationId: "org-1", userId: "user-1", role: "admin", createdAt: "2026-01-01T00:00:00.000Z" }), store, writer, router };

describe("Step 12 queue handlers", () => {
  it("acks a completed import and safely acknowledges an invalid message", async () => {
    const good = new FakeMessage(message);
    await handleOrderImportQueueBatch({ messages: [good] }, context);
    expect(good.acked).toBe(true);
    const poison = new FakeMessage({ unexpected: true });
    await handleOrderImportQueueBatch({ messages: [poison] }, context);
    expect(poison.acked).toBe(true);
    expect(poison.retried).toBe(false);
  });

  it("retries a transient failure and marks exhausted rows through the dead-letter handler", async () => {
    const transient = new FakeMessage(message);
    const failing: OrderImportConsumerContext = { ...context, writer: { async writeOnce() { throw new Error("temporary failure"); } } };
    await handleOrderImportQueueBatch({ messages: [transient] }, failing);
    expect(transient.retried).toBe(true);

    const dead = new FakeMessage(message);
    const failedRows: number[] = [];
    const dlqStore: OrderImportStore = { ...store, async recordRowFailed(_tenant, _importId, failure) { failedRows.push(failure.rowNumber); } };
    await handleOrderImportDeadLetterBatch({ messages: [dead] }, { membershipChecker: context.membershipChecker, store: dlqStore, router: context.router });
    expect(dead.acked).toBe(true);
    expect(failedRows).toEqual([1]);
  });
});
