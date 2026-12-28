import { describe, expect, it } from "vitest";
import { isTenantEnvelope, tenantEnvelope, tenantKey, tenantObjectName, toRole } from "../../src/tenant";

// Unit tests for the tenant-scoped names. No database or token needed.
const a = { orgId: "orgA123", userId: "userA1", requestId: "req-1" };
const b = { orgId: "orgB456", userId: "userA1", requestId: "req-2" }; // same user id, other company

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA123:settings");
    expect(tenantKey(a, "cache", "sales-summary", "2026-11")).toBe("org:orgA123:cache:sales-summary:2026-11");
  });

  it("gives two companies different keys for the same name", () => {
    expect(tenantKey(a, "settings")).not.toBe(tenantKey(b, "settings"));
  });

  it("refuses a part that could forge another company's prefix", () => {
    expect(() => tenantKey(a, "x:org:orgB456:settings")).toThrow(/Unsafe key part/);
    expect(() => tenantKey(a, "")).toThrow(/Unsafe key part/);
    expect(() => tenantKey(a, "a/b")).toThrow(/Unsafe key part/);
  });

  it("refuses a malformed company id and a key with no name", () => {
    expect(() => tenantKey({ orgId: "orgA:evil" }, "settings")).toThrow(/Unsafe company id/);
    expect(() => tenantKey(a)).toThrow(/at least one part/);
  });
});

describe("tenantObjectName", () => {
  it("names a per-user object by company and user", () => {
    expect(tenantObjectName(a)).toBe("org:orgA123:user:userA1");
  });

  it("names a company-wide object by company alone", () => {
    expect(tenantObjectName(a, "company")).toBe("org:orgA123:company");
  });

  it("gives the same user id in two companies two different objects", () => {
    expect(tenantObjectName(a)).not.toBe(tenantObjectName(b));
  });

  it("refuses ids that could change the name's shape", () => {
    expect(() => tenantObjectName({ orgId: "orgA123", userId: "u:company" })).toThrow(/Unsafe user id/);
  });
});

describe("TenantEnvelope", () => {
  it("is built only from the tenant context", () => {
    const ctx = { ...a, orgName: "A Co", role: "admin" as const, tier: "shared" as const };
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "orgA123", userId: "userA1", requestId: "req-1" });
  });

  it("checks the shape of an envelope read back from a queue or workflow", () => {
    expect(isTenantEnvelope(tenantEnvelope(a))).toBe(true);
    expect(isTenantEnvelope({ orgId: "orgA123", userId: "userA1" })).toBe(false);
    expect(isTenantEnvelope({ orgId: "orgA123", userId: 7, requestId: "r" })).toBe(false);
    expect(isTenantEnvelope({ orgId: "org:evil", userId: "u", requestId: "r" })).toBe(false);
    expect(isTenantEnvelope(null)).toBe(false);
  });
});

describe("toRole", () => {
  it("grants admin only for an explicit admin role", () => {
    expect(toRole("admin")).toBe("admin");
    expect(toRole("member,admin")).toBe("admin");
    expect(toRole("member")).toBe("member");
    expect(toRole("owner")).toBe("member"); // unknown roles get the least privilege
  });
});
