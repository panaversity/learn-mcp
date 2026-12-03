import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type { Identity } from "../src/identity";
import {
  DRAFT_TTL_MS,
  type Draft,
  RATE_WINDOW_MS,
  WRITE_LIMIT_PER_MINUTE,
  decideRate,
  draftIsStale,
  getUserState,
  tenantObjectName,
} from "../src/user-state";

/**
 * Step 11's object, tested where it really runs.
 *
 * These tests use the Worker's own `USER_STATE` binding inside workerd, so the
 * script migration, the storage and the JSON protocol are all exercised, not a
 * JavaScript imitation. The pure rule (`decideRate`) is tested on its own too,
 * because that is the part a future edit is most likely to break.
 */

const ayesha: Identity = {
  userId: "user_ayesha",
  userName: "Ayesha",
  orgId: "org_acme",
  orgName: "Acme Traders",
  role: "member",
};

const bilal: Identity = {
  userId: "user_bilal",
  userName: "Bilal",
  orgId: "org_acme",
  orgName: "Acme Traders",
  role: "member",
};

/** Same user id, different company: must never be the same object. */
const ayeshaElsewhere: Identity = { ...ayesha, orgId: "org_bright" };

describe("the object's name", () => {
  it("is built from the company and the user, in the same shape as the KV notes", () => {
    expect(tenantObjectName(ayesha)).toBe("org:org_acme:user:user_ayesha");
  });

  it("separates two users of one company", () => {
    expect(tenantObjectName(ayesha)).not.toBe(tenantObjectName(bilal));
  });

  it("separates one user id across two companies", () => {
    expect(tenantObjectName(ayesha)).not.toBe(tenantObjectName(ayeshaElsewhere));
  });
});

describe("the rate rule", () => {
  const now = Date.parse("2026-12-02T10:00:00.000Z");

  it("allows the limit and refuses the next call", () => {
    let window = null as ReturnType<typeof decideRate>["next"] | null;
    for (let index = 0; index < WRITE_LIMIT_PER_MINUTE; index++) {
      const step = decideRate(window, now + index);
      expect(step.decision.allowed).toBe(true);
      window = step.next;
    }

    const refused = decideRate(window, now + WRITE_LIMIT_PER_MINUTE);
    expect(refused.decision.allowed).toBe(false);
    expect(refused.decision.retryAfterMs).toBeGreaterThan(0);
    expect(refused.decision.retryAfterMs).toBeLessThanOrEqual(RATE_WINDOW_MS);
  });

  it("starts a fresh window after a minute", () => {
    const { next } = decideRate(null, now);
    const later = decideRate(next, now + RATE_WINDOW_MS);
    expect(later.decision.allowed).toBe(true);
    expect(later.next.count).toBe(1);
  });

  it("does not count a refusal against the next minute", () => {
    const full = { startedAt: now, count: WRITE_LIMIT_PER_MINUTE };
    const refused = decideRate(full, now + 1000);
    expect(refused.next).toEqual(full);
  });
});

describe("draft expiry", () => {
  const draft: Draft = {
    customer_id: "C1",
    items: [{ product_id: "P1", quantity: 1 }],
    updated_at: "2026-12-02T10:00:00.000Z",
  };

  it("keeps a draft touched less than a day ago", () => {
    expect(draftIsStale(draft, Date.parse(draft.updated_at) + DRAFT_TTL_MS - 1)).toBe(false);
  });

  it("expires a draft untouched for a day", () => {
    expect(draftIsStale(draft, Date.parse(draft.updated_at) + DRAFT_TTL_MS)).toBe(true);
  });
});

describe("the Durable Object", () => {
  it("stores a draft, returns it, and clears it", async () => {
    const state = getUserState(env, bilal);
    const draft: Draft = {
      customer_id: "C-9",
      items: [{ product_id: "P-9", quantity: 4 }],
      updated_at: new Date().toISOString(),
    };

    await state.writeDraft(draft);
    expect(await state.readDraft()).toEqual(draft);

    expect(await state.clearDraft()).toBe(true);
    expect(await state.readDraft()).toBeNull();
    // Clearing an empty object is not an error.
    expect(await state.clearDraft()).toBe(false);
  });

  it("keeps two users apart", async () => {
    const first = getUserState(env, ayesha);
    const second = getUserState(env, bilal);

    await first.writeDraft({
      customer_id: "C-A",
      items: [{ product_id: "P-A", quantity: 1 }],
      updated_at: new Date().toISOString(),
    });
    await second.writeDraft({
      customer_id: "C-B",
      items: [{ product_id: "P-B", quantity: 2 }],
      updated_at: new Date().toISOString(),
    });

    expect((await first.readDraft())?.customer_id).toBe("C-A");
    expect((await second.readDraft())?.customer_id).toBe("C-B");

    await first.clearDraft();
    await second.clearDraft();
  });

  it("counts write calls exactly, even when they arrive together", async () => {
    const state = getUserState(env, ayeshaElsewhere);
    const now = Date.parse("2026-12-02T11:00:00.000Z");

    // Ten calls at once: the object handles them one at a time, so the count is
    // exactly ten, not ten reads of the same number.
    const together = await Promise.all(
      Array.from({ length: 10 }, () => state.takeWriteToken(now)),
    );
    expect(together.every((decision) => decision.allowed)).toBe(true);
    expect(together.map((decision) => decision.used).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);

    for (let index = 10; index < WRITE_LIMIT_PER_MINUTE; index++) {
      expect((await state.takeWriteToken(now)).allowed).toBe(true);
    }

    const refused = await state.takeWriteToken(now);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterMs).toBe(RATE_WINDOW_MS);

    // A minute later the window has rolled over.
    expect((await state.takeWriteToken(now + RATE_WINDOW_MS)).allowed).toBe(true);
  });
});
