// Unit tests for the tenant module (step 07).
// Mocks D1 so no database is needed; verifies tenant resolution, keys,
// object names and envelopes are tenant-scoped and re-checked per request.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  resolveTenantContext,
  tenantKey,
  tenantObjectName,
  createTenantEnvelope,
  validateTenantEnvelope,
  type TenantContext,
  type TenantEnvelope,
  type EnvWithAuth,
} from './context';

// Mock D1 database
function createMockAuthDb() {
  const memberships = new Map<string, { role: string; orgId: string }>();
  const tenants = new Map<string, { tier: string; binding: string | null }>();

  return {
    prepare: vi.fn((sql: string) => {
      // Membership + organization lookup (re-checked every request)
      if (sql.includes("FROM memberships") && sql.includes("WHERE m.user_id")) {
        return {
          bind: vi.fn((userId: string, orgId: string) => ({
            first: vi.fn(async () => {
              const key = `${userId}:${orgId}`;
              const mem = memberships.get(key);
              if (mem) return { role: mem.role, organization_id: mem.orgId };
              return null;
            }),
          })),
        };
      }

      // Tenants table lookup (tier + routing binding)
      if (sql.includes("FROM tenants") && sql.includes("WHERE org_id")) {
        return {
          bind: vi.fn((orgId: string) => ({
            first: vi.fn(async () => {
              const t = tenants.get(orgId);
              if (!t) return null;
              return { tier: t.tier, database_binding_name: t.binding };
            }),
          })),
        };
      }

      // Users lookup (for /authorize convenience)
      if (sql.includes("FROM users") && sql.includes("WHERE email")) {
        return {
          bind: vi.fn((email: string) => ({
            first: vi.fn(async () => {
              for (const [, u] of memberships) {
                // placeholder; not used in these tests
              }
              return null;
            }),
          })),
        };
      }

      return {
        bind: vi.fn(() => ({
          first: vi.fn(async () => null),
          all: vi.fn(async () => ({ results: [] })),
          run: vi.fn(async () => ({})),
        })),
      };
    }),
    _setMembership: (userId: string, orgId: string, role: string) => {
      memberships.set(`${userId}:${orgId}`, { role, orgId });
    },
    _clearMembership: (userId: string, orgId: string) => {
      memberships.delete(`${userId}:${orgId}`);
    },
    _setTenant: (orgId: string, tier: string, binding: string | null) => {
      tenants.set(orgId, { tier, binding });
    },
    _clearTenant: (orgId: string) => {
      tenants.delete(orgId);
    },
  };
}

// Mock request with Authorization header
function createMockRequest(authHeader: string) {
  return {
    headers: {
      get: vi.fn((name: string) => (name.toLowerCase() === "authorization" ? authHeader : null)),
    },
  } as unknown as Request;
}

function makeToken(payload: Record<string, unknown>): string {
  const enc = (s: string) =>
    Buffer.from(s).toString("base64url").replace(/=/g, "");
  return `${enc(JSON.stringify({ alg: "none", typ: "JWT" }))}.${enc(
    JSON.stringify(payload)
  )}.sig`;
}

describe("Tenant Module: resolveTenantContext", () => {
  let mockAuthDb: ReturnType<typeof createMockAuthDb>;
  let mockEnv: EnvWithAuth;

  beforeEach(() => {
    mockAuthDb = createMockAuthDb();
    mockEnv = { AUTH_DB: mockAuthDb as any };
  });

  it("throws on missing Authorization header", async () => {
    const request = createMockRequest("");
    await expect(resolveTenantContext(request, mockEnv)).rejects.toThrow(
      "Missing or invalid Authorization header"
    );
  });

  it("throws on invalid token format", async () => {
    const request = createMockRequest("Bearer invalid");
    await expect(resolveTenantContext(request, mockEnv)).rejects.toThrow(
      "Invalid token"
    );
  });

  it("throws when token missing organizationId", async () => {
    const token = makeToken({ userId: "user-123" });
    const request = createMockRequest(`Bearer ${token}`);
    await expect(resolveTenantContext(request, mockEnv)).rejects.toThrow(
      "Token missing organizationId or userId"
    );
  });

  it("throws when user not a member of the organization", async () => {
    const token = makeToken({ userId: "user-123", organizationId: "acme" });
    const request = createMockRequest(`Bearer ${token}`);
    await expect(resolveTenantContext(request, mockEnv)).rejects.toThrow(
      "User is not a member of this organization"
    );
  });

  it("resolves context for valid member with shared tier", async () => {
    mockAuthDb._setMembership("user-123", "acme", "member");
    mockAuthDb._setTenant("acme", "shared", null);
    const token = makeToken({ userId: "user-123", organizationId: "acme" });
    const request = createMockRequest(`Bearer ${token}`);

    const ctx = await resolveTenantContext(request, mockEnv);

    expect(ctx.orgId).toBe("acme");
    expect(ctx.userId).toBe("user-123");
    expect(ctx.role).toBe("member");
    expect(ctx.tier).toBe("shared");
    expect(ctx.hyperdriveBinding).toBe("HYPERDRIVE");
  });

  it("resolves context for admin with enterprise tier and dedicated binding", async () => {
    mockAuthDb._setMembership("admin-456", "bigbox", "admin");
    mockAuthDb._setTenant("bigbox", "enterprise", "HYPERDRIVE_BIGBOX");
    const token = makeToken({ userId: "admin-456", organizationId: "bigbox" });
    const request = createMockRequest(`Bearer ${token}`);

    const ctx = await resolveTenantContext(request, mockEnv);

    expect(ctx.orgId).toBe("bigbox");
    expect(ctx.role).toBe("admin");
    expect(ctx.tier).toBe("enterprise");
    expect(ctx.hyperdriveBinding).toBe("HYPERDRIVE_BIGBOX");
  });

  it("reflects demoted admin immediately (role re-checked on every request)", async () => {
    mockAuthDb._setMembership("admin-456", "bigbox", "admin");
    mockAuthDb._setTenant("bigbox", "enterprise", "HYPERDRIVE_BIGBOX");
    const token = makeToken({ userId: "admin-456", organizationId: "bigbox" });
    const request = createMockRequest(`Bearer ${token}`);

    let ctx = await resolveTenantContext(request, mockEnv);
    expect(ctx.role).toBe("admin");

    mockAuthDb._setMembership("admin-456", "bigbox", "member");
    ctx = await resolveTenantContext(request, mockEnv);
    expect(ctx.role).toBe("member");
  });

  it("reflects removed member immediately (membership re-checked on every request)", async () => {
    mockAuthDb._setMembership("user-123", "acme", "member");
    mockAuthDb._setTenant("acme", "shared", null);
    const token = makeToken({ userId: "user-123", organizationId: "acme" });
    const request = createMockRequest(`Bearer ${token}`);

    let ctx = await resolveTenantContext(request, mockEnv);
    expect(ctx.orgId).toBe("acme");

    mockAuthDb._clearMembership("user-123", "acme");
    await expect(resolveTenantContext(request, mockEnv)).rejects.toThrow(
      "User is not a member of this organization"
    );
  });
});

describe("Tenant Module: tenantKey", () => {
  it("builds tenant-scoped KV keys with org prefix", () => {
    const ctx: TenantContext = { orgId: "acme", userId: "user-123", role: "member", tier: "shared" };
    expect(tenantKey(ctx, "settings")).toBe("org:acme:settings");
    expect(tenantKey(ctx, "notes", "note-1")).toBe("org:acme:notes:note-1");
    expect(tenantKey(ctx, "cache", "key", "subkey")).toBe("org:acme:cache:key:subkey");
  });

  it("different orgs produce different keys", () => {
    const ctx1: TenantContext = { orgId: "acme", userId: "user-123", role: "member", tier: "shared" };
    const ctx2: TenantContext = { orgId: "bigbox", userId: "user-123", role: "member", tier: "enterprise" };
    expect(tenantKey(ctx1, "settings")).not.toBe(tenantKey(ctx2, "settings"));
  });
});

describe("Tenant Module: tenantObjectName", () => {
  it("builds tenant-scoped Durable Object names", () => {
    const ctx: TenantContext = { orgId: "acme", userId: "user-123", role: "member", tier: "shared" };
    expect(tenantObjectName(ctx, "drafts")).toBe("org:acme:user:user-123:drafts");
    expect(tenantObjectName(ctx, "rate-limits")).toBe("org:acme:user:user-123:rate-limits");
  });

  it("different orgs/users produce different names", () => {
    const ctx1: TenantContext = { orgId: "acme", userId: "user-123", role: "member", tier: "shared" };
    const ctx2: TenantContext = { orgId: "acme", userId: "user-456", role: "member", tier: "shared" };
    const ctx3: TenantContext = { orgId: "bigbox", userId: "user-123", role: "member", tier: "enterprise" };
    expect(tenantObjectName(ctx1, "drafts")).not.toBe(tenantObjectName(ctx2, "drafts"));
    expect(tenantObjectName(ctx1, "drafts")).not.toBe(tenantObjectName(ctx3, "drafts"));
  });
});

describe("Tenant Module: createTenantEnvelope", () => {
  it("creates envelope with orgId, userId, and unique requestId", () => {
    const ctx: TenantContext = { orgId: "acme", userId: "user-123", role: "member", tier: "shared" };
    const env1 = createTenantEnvelope(ctx);
    const env2 = createTenantEnvelope(ctx);

    expect(env1.orgId).toBe("acme");
    expect(env1.userId).toBe("user-123");
    expect(env1.requestId).toBeDefined();
    expect(env1.requestId).not.toBe(env2.requestId); // unique per call
  });
});

describe("Tenant Module: validateTenantEnvelope", () => {
  let mockAuthDb: ReturnType<typeof createMockAuthDb>;
  let mockEnv: EnvWithAuth;

  beforeEach(() => {
    mockAuthDb = createMockAuthDb();
    mockEnv = { AUTH_DB: mockAuthDb as any };
  });

  it("validates envelope and returns context for valid member", async () => {
    mockAuthDb._setMembership("user-123", "acme", "member");
    mockAuthDb._setTenant("acme", "shared", null);
    const envelope: TenantEnvelope = { orgId: "acme", userId: "user-123", requestId: "req-1" };

    const ctx = await validateTenantEnvelope(envelope, mockEnv);

    expect(ctx.orgId).toBe("acme");
    expect(ctx.userId).toBe("user-123");
    expect(ctx.role).toBe("member");
    expect(ctx.tier).toBe("shared");
  });

  it("rejects envelope for removed member", async () => {
    mockAuthDb._setMembership("user-123", "acme", "member");
    mockAuthDb._setTenant("acme", "shared", null);
    const envelope: TenantEnvelope = { orgId: "acme", userId: "user-123", requestId: "req-1" };

    await validateTenantEnvelope(envelope, mockEnv);

    mockAuthDb._clearMembership("user-123", "acme");
    await expect(validateTenantEnvelope(envelope, mockEnv)).rejects.toThrow(
      "User no longer a member"
    );
  });

  it("reflects demoted role in envelope validation", async () => {
    mockAuthDb._setMembership("admin-456", "bigbox", "admin");
    mockAuthDb._setTenant("bigbox", "enterprise", "HYPERDRIVE_BIGBOX");
    const envelope: TenantEnvelope = { orgId: "bigbox", userId: "admin-456", requestId: "req-1" };

    let ctx = await validateTenantEnvelope(envelope, mockEnv);
    expect(ctx.role).toBe("admin");

    mockAuthDb._setMembership("admin-456", "bigbox", "member");
    ctx = await validateTenantEnvelope(envelope, mockEnv);
    expect(ctx.role).toBe("member");
  });
});
