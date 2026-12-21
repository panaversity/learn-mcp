import { describe, expect, it } from "vitest";
import { makeTenantEnvelope, tenantKey, tenantObjectName } from "../src/tenant";

const ctx = { orgId: "org_123", userId: "user_456", role: "member" as const, tier: "shared" as const };

describe("tenant helpers", () => {
  it("builds tenant-scoped KV keys", () => {
    expect(tenantKey(ctx, "notes", "note-1")).toBe("org:org_123:notes:note-1");
  });

  it("builds tenant-scoped Durable Object names", () => {
    expect(tenantObjectName(ctx)).toBe("org:org_123:user:user_456:state");
    expect(tenantObjectName(ctx, "draft-order")).toBe("org:org_123:user:user_456:draft-order");
  });

  it("builds a tenant envelope for background work", () => {
    expect(makeTenantEnvelope(ctx, "req-1")).toEqual({
      orgId: "org_123",
      userId: "user_456",
      requestId: "req-1"
    });
  });

  it("rejects empty or unsafe key parts", () => {
    expect(() => tenantKey({ ...ctx, orgId: "" }, "notes")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey(ctx, "bad:part")).toThrow();
    expect(() => tenantObjectName({ ...ctx, userId: " " })).toThrow();
    expect(() => makeTenantEnvelope(ctx, "")).toThrow();
  });
});
