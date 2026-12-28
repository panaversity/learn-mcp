// Step 13 local tests for Cloudflare Vitest pool. Not runnable until approved `npm install`; no external resources.
import { describe, it, expect } from "vitest";
import { env } from "cloudflare:test";
import type { UserState } from "../src/user-state.js";
import { tenantObjectName } from "../src/tenant/tenant.js";
import { RATE_MAX_WRITES } from "../src/user-state.js";

function stub(name: string): DurableObjectStub<UserState> {
  return env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(name)) as unknown as DurableObjectStub<UserState>;
}

describe("Step 13 UserState", () => {
  it("names Durable Objects per org+user; same user id in different companies never shares", () => {
    const a = tenantObjectName({ orgId: "org-a", userId: "user-1", role: "member" });
    const b = tenantObjectName({ orgId: "org-b", userId: "user-1", role: "member" });
    expect(a).toBe("org:org-a:user:user-1");
    expect(b).toBe("org:org-b:user:user-1");
    expect(a).not.toBe(b);
  });

  it("persists draft per key and clears after", async () => {
    const s = stub(tenantObjectName({ orgId: "org-a", userId: "user-1", role: "member" }));
    await s.clearDraft();
    await s.addToDraft({ customerId: "cust-1", productId: "prod-1", quantity: 2 });
    const draft = await s.getDraft();
    expect(draft?.customerId).toBe("cust-1");
    expect(draft?.items).toEqual([{ productId: "prod-1", quantity: 2 }]);
    await s.clearDraft();
    expect(await s.getDraft()).toBeNull();
  });

  it("enforces exact per-user rate limit under truly simultaneous calls", async () => {
    const s = stub(tenantObjectName({ orgId: "org-a", userId: "rate-user", role: "member" }));
    const now = Date.now();
    const results = await Promise.all(Array.from({ length: RATE_MAX_WRITES + 10 }, () => s.consumeRateLimit(now)));
    const allowed = results.filter((r) => r.allowed).length;
    expect(allowed).toBe(RATE_MAX_WRITES);
    expect(results.length).toBe(RATE_MAX_WRITES + 10);
  });

  it("isolates rate limits across tenants with same user id", async () => {
    const a = stub(tenantObjectName({ orgId: "org-a", userId: "same", role: "member" }));
    const b = stub(tenantObjectName({ orgId: "org-b", userId: "same", role: "member" }));
    const now = Date.now();
    await Promise.all(Array.from({ length: RATE_MAX_WRITES }, () => a.consumeRateLimit(now)));
    const aBlocked = await a.consumeRateLimit(now);
    const bAllowed = await b.consumeRateLimit(now);
    expect(aBlocked.allowed).toBe(false);
    expect(bAllowed.allowed).toBe(true);
  });
});
