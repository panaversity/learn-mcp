import { describe, it, expect } from "vitest";
import { tenantObjectName, AuthError } from "../src/tenant/tenant.js";
import { RATE_MAX_WRITES, RATE_WINDOW_MS } from "../src/user-state-constants.js";

describe("Step 15 isolation and rate-limit constants", () => {
  it("uses verified org+user for Durable Object name; no tool input", () => {
    expect(tenantObjectName({ orgId: "org-a", userId: "user-1", role: "member" })).toBe("org:org-a:user:user-1");
    expect(tenantObjectName({ orgId: "org-b", userId: "user-1", role: "member" })).toBe("org:org-b:user:user-1");
  });

  it("rejects unsafe key segments", () => {
    expect(() => tenantObjectName({ orgId: "org-a", userId: "user:1", role: "member" })).toThrow(AuthError);
    expect(() => tenantObjectName({ orgId: "org-a", userId: "user/1", role: "member" })).toThrow(AuthError);
  });

  it("defines official 20 writes per user per minute", () => {
    expect(RATE_MAX_WRITES).toBe(20);
    expect(RATE_WINDOW_MS).toBe(60_000);
  });
});
