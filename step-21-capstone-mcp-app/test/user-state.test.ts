import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { userStateFor, type DraftPurchaseOrder, type CreatedPurchaseOrder } from "../src/user-state";

const USER_ID = "same-user-id";
const ORG_A = "user-state-org-a";
const ORG_B = "user-state-org-b";

describe("UserState object routing", () => {
  it("never shares an object between two companies that have the same user ID", async () => {
    const nameA = tenantObjectName({ orgId: ORG_A, userId: USER_ID });
    const nameB = tenantObjectName({ orgId: ORG_B, userId: USER_ID });

    expect(nameA).not.toBe(nameB);
    expect(nameA.startsWith(`org:${ORG_A}:user:${USER_ID}`)).toBe(true);
    expect(nameB.startsWith(`org:${ORG_B}:user:${USER_ID}`)).toBe(true);

    const stubA = userStateFor({ orgId: ORG_A, userId: USER_ID }, env.USER_STATE);
    const stubB = userStateFor({ orgId: ORG_B, userId: USER_ID }, env.USER_STATE);

    expect(await stubA.objectName()).toBe(nameA);
    expect(await stubB.objectName()).toBe(nameB);
    expect(stubA.id.equals(stubB.id)).toBe(false);
  }, 30_000);

  it("routes the same company and user to the same object every time", async () => {
    const tenant = { orgId: ORG_A, userId: USER_ID };
    const first = userStateFor(tenant, env.USER_STATE);
    const second = userStateFor(tenant, env.USER_STATE);

    expect(first.id.equals(second.id)).toBe(true);
    expect(await first.objectName()).toBe(await second.objectName());
  }, 30_000);

  it("keeps each company's draft apart for the same user ID", async () => {
    const stubA = userStateFor({ orgId: ORG_A, userId: USER_ID }, env.USER_STATE);
    const stubB = userStateFor({ orgId: ORG_B, userId: USER_ID }, env.USER_STATE);
    await stubA.clearDraft();
    await stubB.clearDraft();

    await stubA.addToDraft({ productId: "prod-1", quantity: 2 }, { supplierId: "sup-1" });

    expect(await stubB.viewDraft()).toBeNull();
    const draftA = await stubA.viewDraft();
    expect(draftA?.supplierId).toBe("sup-1");
    expect(draftA?.lines).toEqual([{ productId: "prod-1", quantity: 2 }]);
  }, 30_000);

  it("builds a draft over several calls and clears it only after a completed submit", async () => {
    const stub = userStateFor({ orgId: ORG_A, userId: USER_ID }, env.USER_STATE);
    await stub.clearDraft();

    await stub.addToDraft({ productId: "prod-1", quantity: 1 });
    const merged = await stub.addToDraft({ productId: "prod-1", quantity: 2 });
    expect(merged.lines).toEqual([{ productId: "prod-1", quantity: 3 }]);

    const begun = await stub.beginSubmit();
    expect(begun.status).toBe("ready");
    if (begun.status !== "ready") return;

    expect((await stub.beginSubmit()).status).toBe("in_progress");

    await stub.abortSubmit();
    expect(await stub.viewDraft()).not.toBeNull();

    const order: CreatedPurchaseOrder = {
      poId: "PO-TEST0000001",
      supplierId: "sup-1",
      lineCount: 1,
      totalAmount: 30,
      createdAt: "2026-12-28T00:00:00.000Z"
    };
    await stub.completeSubmit(order);
    expect(await stub.viewDraft()).toBeNull();
  }, 30_000);

  it("counts simultaneous write calls exactly and refuses past 20 per minute", async () => {
    const stub = userStateFor({ orgId: "rate-limit-org", userId: "rate-limit-user" }, env.USER_STATE);

    const results = await Promise.all(Array.from({ length: 25 }, () => stub.takeRateToken()));

    expect(results.filter((result) => result.allowed)).toHaveLength(20);
    const denied = results.filter((result) => !result.allowed);
    expect(denied).toHaveLength(5);
    for (const result of denied) {
      if (result.allowed) continue;
      expect(result.retryAfterSeconds).toBeGreaterThan(0);
      expect(result.retryAfterSeconds).toBeLessThanOrEqual(60);
    }

    const later = await stub.takeRateToken("write", Date.now() + 61_000);
    expect(later.allowed).toBe(true);
  }, 60_000);

  it("keeps AI-backed calls in their own bucket, separate from writes", async () => {
    const stub = userStateFor({ orgId: "ai-rate-org", userId: "ai-rate-user" }, env.USER_STATE);

    const writes = await Promise.all(Array.from({ length: 20 }, () => stub.takeRateToken("write")));
    expect(writes.every((result) => result.allowed)).toBe(true);
    expect((await stub.takeRateToken("write")).allowed).toBe(false);
    expect((await stub.takeRateToken("ai")).allowed).toBe(true);
  }, 60_000);

  it("clears a draft left untouched for 24 hours when the alarm fires", async () => {
    const stub = userStateFor({ orgId: "alarm-org", userId: "alarm-user" }, env.USER_STATE);
    await stub.clearDraft();
    await stub.addToDraft({ productId: "prod-1", quantity: 1 });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.viewDraft()).not.toBeNull();

    await runInDurableObject(stub, async (_instance, state) => {
      const draft = await state.storage.get<DraftPurchaseOrder>("draft");
      expect(draft).toBeDefined();
      await state.storage.put("draft", { ...draft!, updatedAt: Date.now() - 25 * 60 * 60 * 1000 });
      await state.storage.setAlarm(Date.now());
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.viewDraft()).toBeNull();
  }, 60_000);
});
