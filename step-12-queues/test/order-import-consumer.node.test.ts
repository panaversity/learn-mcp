import { describe, expect, it } from "vitest";
import type { TxQueryable } from "../src/sales/db.js";
import type { MemberRecord, TenantContext } from "../src/tenant/tenant.js";
import { createOrderImportMessage, makeIdempotencyKey, type OrderImportMessage, type OrderImportRow } from "../src/orders/order-import-message.js";
import { canImportOrders, type OrderImportMembershipChecker } from "../src/orders/order-import-membership.js";
import { getImportStatus } from "../src/orders/order-imports.js";
import { consumeOrderImportDeadLetter, consumeOrderImportMessage, PermanentOrderImportError, TransientOrderImportError, type OrderImportConsumerContext } from "../src/orders/order-import-consumer.js";
import type { CreateImportInput, ImportFailure, ImportStatusView, OrderImportRouter, OrderImportStore, OrderWriter } from "../src/orders/order-import-store.js";

const TENANT: TenantContext = { orgId: "org-1", userId: "user-1", role: "member", tier: "shared" };
const OTHER_TENANT: TenantContext = { orgId: "org-2", userId: "user-1", role: "member", tier: "shared" };
const ROW: OrderImportRow = { rowNumber: 1, customerId: "customer-1", productId: "product-1", quantity: 1 };

function member(role = "admin", organizationId = TENANT.orgId, userId = TENANT.userId): MemberRecord {
  return { id: "member-1", organizationId, userId, role, createdAt: "2026-12-03T00:00:00.000Z" };
}

function message(orgId = TENANT.orgId, userId = TENANT.userId): OrderImportMessage {
  return createOrderImportMessage({ orgId, userId, requestId: "request-1", importId: "import-1", batchNumber: 1, rows: [ROW] });
}

class MemoryStore implements OrderImportStore {
  importOrg = TENANT.orgId;
  created: CreateImportInput[] = [];
  invalid: Array<{ importId: string; failure: ImportFailure }> = [];
  failed: Array<{ tenantOrgId: string; importId: string; failure: ImportFailure; transient: boolean }> = [];
  refused: Array<{ tenantOrgId: string; importId: string; reason: string }> = [];
  succeeded = new Set<string>();
  refusedTenantOrgId: string | null = null;

  async createImport(_tenant: TenantContext, input: CreateImportInput): Promise<void> { this.created.push(input); }
  async recordInvalidRow(_tenant: TenantContext, importId: string, failure: ImportFailure): Promise<void> { this.invalid.push({ importId, failure }); }
  async assertImportBelongsToTenant(tenant: TenantContext, _importId: string): Promise<void> {
    if (tenant.orgId !== this.importOrg || tenant.userId !== TENANT.userId) throw new PermanentOrderImportError("Import not found.");
  }
  async refuseImport(tenant: TenantContext, importId: string, reason: string): Promise<void> { this.refused.push({ tenantOrgId: tenant.orgId, importId, reason }); }
  async recordRowSucceeded(tenant: TenantContext, importId: string, rowNumber: number): Promise<void> {
    if (this.refusedTenantOrgId === tenant.orgId) throw new TransientOrderImportError("Unable to record success.");
    this.succeeded.add(JSON.stringify([tenant.orgId, importId, rowNumber]));
  }
  async recordRowFailed(tenant: TenantContext, importId: string, failure: ImportFailure, transient: boolean): Promise<void> {
    this.failed.push({ tenantOrgId: tenant.orgId, importId, failure, transient });
  }
  async getStatus(tenant: TenantContext, importId: string): Promise<ImportStatusView | null> {
    if (tenant.orgId !== this.importOrg) return null;
    if (this.refused.some((entry) => entry.tenantOrgId === tenant.orgId && entry.importId === importId)) {
      return { importId, status: "failed", totalRows: 1, processedRows: 0, failedRows: 1, finished: true, failures: [{ rowNumber: 1, reason: this.refused[0]!.reason }] };
    }
    return { importId, status: "completed", totalRows: 1, processedRows: 1, failedRows: 0, finished: true, failures: [] };
  }
}

class MemoryRouter implements OrderImportRouter {
  calls = 0;
  async forTenant<T>(tenant: TenantContext, fn: (db: TxQueryable) => Promise<T>): Promise<T> {
    this.calls++;
    if (tenant.orgId !== TENANT.orgId) throw new PermanentOrderImportError("Cross-tenant router rejection.");
    const db: TxQueryable = { async query(): Promise<{ rows: unknown[]; rowCount: number | null }> { return { rows: [], rowCount: 0 }; } };
    return fn(db);
  }
}

class MemoryWriter implements OrderWriter {
  appliedKeys = new Set<string>();
  calls = 0;
  writtenOrderKeys: string[] = [];
  mode: "ok" | "permanent" | "transient" = "ok";

  async writeOnce(_db: TxQueryable, _tenant: TenantContext, _row: OrderImportRow, idempotencyKey: string, _importId: string): Promise<void> {
    this.calls++;
    if (this.mode === "permanent") throw new PermanentOrderImportError("Permanent validation failure.");
    if (this.mode === "transient") throw new TransientOrderImportError("Transient database failure.");
    if (!this.appliedKeys.has(idempotencyKey)) {
      this.appliedKeys.add(idempotencyKey);
      this.writtenOrderKeys.push(idempotencyKey);
    }
  }
}

function context(membershipChecker: OrderImportMembershipChecker, store = new MemoryStore(), writer = new MemoryWriter(), router = new MemoryRouter()): OrderImportConsumerContext {
  return { membershipChecker, store, writer, router };
}

describe("Step 12 consumer foundation", () => {
  it("accepts versioned schema-valid messages and rejects invalid messages without writes", async () => {
    const writer = new MemoryWriter();
    const result = await consumeOrderImportMessage(message(), context(async () => member(), new MemoryStore(), writer));
    expect(result.action).toBe("ack");
    expect(writer.calls).toBe(1);

    const invalid = await consumeOrderImportMessage({ ...message(), orgId: "" }, context(async () => member(), new MemoryStore(), writer));
    expect(invalid.action).toBe("ack");
    expect(invalid.reason).toBe("INVALID_MESSAGE");
    expect(writer.calls).toBe(1);
  });

  it("uses orgId + importId + rowNumber for idempotent duplicate delivery", async () => {
    const store = new MemoryStore();
    const writer = new MemoryWriter();
    const ctx = context(async () => member(), store, writer);

    await consumeOrderImportMessage(message(), ctx);
    await consumeOrderImportMessage(message(), ctx);

    expect(writer.calls).toBe(2);
    expect(writer.writtenOrderKeys).toEqual([makeIdempotencyKey(TENANT.orgId, "import-1", 1)]);
    expect(writer.writtenOrderKeys).toHaveLength(1);
    expect(store.succeeded.size).toBe(1);
  });

  it("rechecks membership before writes and rejects removal or demotion", async () => {
    const removed = new MemoryWriter();
    const removedStore = new MemoryStore();
    const removedResult = await consumeOrderImportMessage(message(), context(async () => null, removedStore, removed));
    expect(removedResult.action).toBe("ack");
    expect(removed.calls).toBe(0);
    expect(removedStore.refused).toHaveLength(1);

    let calls = 0;
    const demoted = new MemoryWriter();
    const demotedStore = new MemoryStore();
    const demotedResult = await consumeOrderImportMessage(message(), context(async () => {
      calls++;
      return member(calls === 1 ? "admin" : "viewer");
    }, demotedStore, demoted));
    expect(demotedResult.action).toBe("ack");
    expect(demoted.calls).toBe(0);
    expect(demotedStore.refused).toHaveLength(1);

    expect(canImportOrders("admin")).toBe(true);
    expect(canImportOrders("owner,admin")).toBe(true);
    expect(canImportOrders("member")).toBe(true);
    expect(canImportOrders("viewer")).toBe(false);
    expect(canImportOrders("unknown")).toBe(false);
  });

  it("rejects cross-tenant messages and imports", async () => {
    const writer = new MemoryWriter();
    const store = new MemoryStore();
    const wrongTenantMessage = await consumeOrderImportMessage(message(OTHER_TENANT.orgId, OTHER_TENANT.userId), context(async (tenant) => member("admin", tenant.orgId, tenant.userId), store, writer));
    expect(wrongTenantMessage.action).toBe("ack");
    expect(writer.calls).toBe(0);

    const wrongTenantMember = await consumeOrderImportMessage(message(), context(async () => member("admin", OTHER_TENANT.orgId), store, writer));
    expect(wrongTenantMember.action).toBe("ack");
    expect(writer.calls).toBe(0);
  });

  it("separates permanent and transient failures", async () => {
    const permanentWriter = new MemoryWriter();
    permanentWriter.mode = "permanent";
    const permanentStore = new MemoryStore();
    const permanent = await consumeOrderImportMessage(message(), context(async () => member(), permanentStore, permanentWriter));
    expect(permanent.action).toBe("ack");
    expect(permanent.failedRows).toBe(1);
    expect(permanentStore.failed[0]?.transient).toBe(false);

    const transientWriter = new MemoryWriter();
    transientWriter.mode = "transient";
    const transientStore = new MemoryStore();
    const transient = await consumeOrderImportMessage(message(), context(async () => member(), transientStore, transientWriter));
    expect(transient.action).toBe("retry");
    expect(transient.failedRows).toBe(1);
    expect(transientStore.failed[0]?.transient).toBe(true);
  });

  it("records safe permanent failures and supports dead-letter handling", async () => {
    const writer = new MemoryWriter();
    writer.mode = "permanent";
    const store = new MemoryStore();
    const permanent = await consumeOrderImportMessage(message(), context(async () => member(), store, writer));
    expect(permanent.action).toBe("ack");
    expect(store.failed[0]?.failure.reason).toBe("Permanent validation failure.");

    const dlq = await consumeOrderImportDeadLetter(message(), {
      membershipChecker: async () => member(),
      store,
      router: new MemoryRouter(),
    });
    expect(dlq.action).toBe("ack");
    expect(dlq.failedRows).toBe(1);
  });

  it("keeps import status tenant-scoped", async () => {
    const store = new MemoryStore();
    const membership: OrderImportMembershipChecker = async () => member();
    const own = await getImportStatus(TENANT, "import-1", { store }, membership);
    expect(own?.importId).toBe("import-1");

    const otherStore = new MemoryStore();
    const otherMembership: OrderImportMembershipChecker = async () => member("admin", OTHER_TENANT.orgId, OTHER_TENANT.userId);
    const other = await getImportStatus(OTHER_TENANT, "import-1", { store: otherStore }, otherMembership);
    expect(other).toBeNull();
  });
});
