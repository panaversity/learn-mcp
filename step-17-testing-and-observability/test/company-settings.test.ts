import { describe, expect, it } from "vitest";
import {
  companySettingsInputSchema,
  getCompanySettings,
  type SettingsKv
} from "../src/company-settings";
import type { ToolTenantContext } from "../src/tenant";

const tenant: ToolTenantContext = { orgId: "settings-unit-org", userId: "settings-unit-user", role: "admin" };
const cacheKey = `org:${tenant.orgId}:settings`;

function memoryKv(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const kv = {
    get: async (key: string, type?: string) => {
      const value = store.get(key);
      if (value === undefined) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    }
  } as unknown as SettingsKv;
  return { kv, store };
}

describe("company settings input schema", () => {
  const valid = { currency: "USD", fiscalYearStart: "04-01", salesThreshold: 10_000 };

  it("accepts a valid setting", () => {
    expect(companySettingsInputSchema.safeParse(valid).success).toBe(true);
  });

  it("accepts February 29, a real leap-year date", () => {
    expect(companySettingsInputSchema.safeParse({ ...valid, fiscalYearStart: "02-29" }).success).toBe(true);
  });

  it("rejects a lowercase currency, an impossible date and a negative threshold", () => {
    expect(companySettingsInputSchema.safeParse({ ...valid, currency: "usd" }).success).toBe(false);
    expect(companySettingsInputSchema.safeParse({ ...valid, fiscalYearStart: "13-01" }).success).toBe(false);
    expect(companySettingsInputSchema.safeParse({ ...valid, fiscalYearStart: "02-30" }).success).toBe(false);
    expect(companySettingsInputSchema.safeParse({ ...valid, salesThreshold: -1 }).success).toBe(false);
  });

  it("rejects extra keys", () => {
    expect(companySettingsInputSchema.safeParse({ ...valid, orgId: "another-company" }).success).toBe(false);
  });
});

describe("company settings cache", () => {
  const cached = {
    scope: "verified signed-in company" as const,
    configured: true,
    currency: "EUR",
    fiscalYearStart: "07-01",
    salesThreshold: 25_000,
    updatedAt: "2026-01-01T00:00:00Z"
  };

  it("returns a cached value without touching the database", async () => {
    const { kv } = memoryKv({ [cacheKey]: JSON.stringify(cached) });
    await expect(getCompanySettings(tenant, undefined, kv)).resolves.toEqual(cached);
  });

  it("ignores an invalid cached value and then needs the database", async () => {
    const { kv } = memoryKv({ [cacheKey]: JSON.stringify({ currency: "EUR" }) });
    await expect(getCompanySettings(tenant, undefined, kv)).rejects.toThrow("Sales database is not configured");
  });

  it("needs the database on a cache miss", async () => {
    await expect(getCompanySettings(tenant, undefined, memoryKv().kv)).rejects.toThrow("Sales database is not configured");
  });

  it("keys the cache by company, so another company misses it", async () => {
    const { kv } = memoryKv({ [cacheKey]: JSON.stringify(cached) });
    const otherCompany: ToolTenantContext = { ...tenant, orgId: "settings-unit-org-b" };
    await expect(getCompanySettings(otherCompany, undefined, kv)).rejects.toThrow("Sales database is not configured");
  });
});
