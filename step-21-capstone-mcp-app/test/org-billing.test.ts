import { describe, expect, it } from "vitest";
import { billingPeriod, OrgBilling, orgBillingFor, USAGE_KEY } from "../src/org-billing";
import { tenantKey } from "../src/tenant";

function makeFakeContext() {
  const data = new Map<string, unknown>();
  let putCalls = 0;
  const storage = {
    async get<T>(key: string): Promise<T | undefined> {
      return data.has(key) ? (structuredClone(data.get(key)) as T) : undefined;
    },
    async put(key: string, value: unknown): Promise<void> {
      putCalls += 1;
      data.set(key, structuredClone(value));
    },
    async delete(key: string): Promise<boolean> {
      return data.delete(key);
    }
  };
  const ctx = { storage } as unknown as DurableObjectState;
  const org = new OrgBilling(ctx, {} as Env);
  return {
    org,
    putCount: () => putCalls,
    stored: () => data.get(USAGE_KEY)
  };
}

describe("billingPeriod", () => {
  it("formats the UTC calendar month as YYYY-MM", () => {
    expect(billingPeriod(new Date("2026-01-31T23:59:59Z"))).toBe("2026-01");
    expect(billingPeriod(new Date("2026-02-01T00:00:00Z"))).toBe("2026-02");
    expect(billingPeriod(new Date("2026-12-05T12:00:00Z"))).toBe("2026-12");
  });

  it("uses UTC rather than a local timezone offset", () => {
    expect(billingPeriod(new Date("2026-03-01T01:30:00+02:00"))).toBe("2026-02");
    expect(billingPeriod(new Date("2026-02-01T00:30:00+02:00"))).toBe("2026-01");
  });

  it("defaults to the current UTC month", () => {
    expect(billingPeriod()).toBe(new Date().toISOString().slice(0, 7));
  });
});

describe("OrgBilling", () => {
  it("starts with zero usage and reads without writing to storage", async () => {
    const { org, putCount } = makeFakeContext();
    expect(await org.usage("2026-05")).toEqual({ period: "2026-05", used: 0, byTool: {} });
    expect(await org.usage()).toEqual({ period: billingPeriod(), used: 0, byTool: {} });
    expect(putCount()).toBe(0);
  });

  it("enforces the monthly limit atomically and never charges refused calls", async () => {
    const { org, putCount } = makeFakeContext();

    const first = await org.takeUnits({ period: "2026-05", limit: 100, cost: 60, tool: "create_po" });
    expect(first).toEqual({ allowed: true, period: "2026-05", used: 60, limit: 100, remaining: 40, cost: 60 });
    expect(putCount()).toBe(1);

    const refused = await org.takeUnits({ period: "2026-05", limit: 100, cost: 50, tool: "create_po" });
    expect(refused.allowed).toBe(false);
    expect(refused.used).toBe(60);
    expect(refused.remaining).toBe(40);
    expect(putCount()).toBe(1);

    const exact = await org.takeUnits({ period: "2026-05", limit: 100, cost: 40, tool: "create_po" });
    expect(exact).toEqual({ allowed: true, period: "2026-05", used: 100, limit: 100, remaining: 0, cost: 40 });

    const over = await org.takeUnits({ period: "2026-05", limit: 100, cost: 1, tool: "create_po" });
    expect(over).toEqual({ allowed: false, period: "2026-05", used: 100, limit: 100, remaining: 0, cost: 1 });
    expect(putCount()).toBe(2);
    expect(await org.usage("2026-05")).toEqual({ period: "2026-05", used: 100, byTool: { create_po: 100 } });
  });

  it("accumulates per-tool sums only for charged calls", async () => {
    const { org } = makeFakeContext();
    await org.takeUnits({ period: "2026-05", limit: 100, cost: 10, tool: "search_products" });
    await org.takeUnits({ period: "2026-05", limit: 100, cost: 15, tool: "search_products" });
    await org.takeUnits({ period: "2026-05", limit: 100, cost: 25, tool: "submit_po" });
    const refused = await org.takeUnits({ period: "2026-05", limit: 100, cost: 60, tool: "search_products" });
    expect(refused.allowed).toBe(false);

    expect(await org.usage("2026-05")).toEqual({
      period: "2026-05",
      used: 50,
      byTool: { search_products: 25, submit_po: 25 }
    });
  });

  it("resets usage when the billing period rolls over", async () => {
    const { org, putCount } = makeFakeContext();
    await org.takeUnits({ period: "2026-05", limit: 100, cost: 90, tool: "create_po" });

    expect(await org.usage("2026-06")).toEqual({ period: "2026-06", used: 0, byTool: {} });
    expect(putCount()).toBe(1);

    const nextMonth = await org.takeUnits({ period: "2026-06", limit: 100, cost: 80, tool: "create_po" });
    expect(nextMonth.allowed).toBe(true);
    expect(nextMonth.used).toBe(80);
    expect(await org.usage("2026-06")).toEqual({ period: "2026-06", used: 80, byTool: { create_po: 80 } });
    expect(putCount()).toBe(2);
  });

  it("normalizes non-positive costs to a free allowed call and fractional costs to integers", async () => {
    const { org, putCount } = makeFakeContext();
    const free = await org.takeUnits({ period: "2026-05", limit: 10, cost: 0, tool: "get_my_plan" });
    expect(free).toEqual({ allowed: true, period: "2026-05", used: 0, limit: 10, remaining: 10, cost: 0 });
    const negative = await org.takeUnits({ period: "2026-05", limit: 10, cost: -5, tool: "get_my_plan" });
    expect(negative.allowed).toBe(true);
    expect(negative.cost).toBe(0);
    expect(putCount()).toBe(0);

    const fractional = await org.takeUnits({ period: "2026-05", limit: 10, cost: 1.2, tool: "search" });
    expect(fractional.cost).toBe(2);
    expect(fractional.used).toBe(2);
  });
});

describe("orgBillingFor", () => {
  it("addresses the company-only tenant key on the namespace", async () => {
    const lookedUpNames: string[] = [];
    const rpcStub = {
      async usage() {
        return { period: "2026-05", used: 0, byTool: {} };
      },
      async takeUnits(input: { period: string; limit: number; cost: number; tool: string }) {
        return { allowed: true, ...input, used: input.cost, remaining: input.limit - input.cost };
      }
    };
    const namespace = {
      getByName(name: string) {
        lookedUpNames.push(name);
        return rpcStub;
      }
    } as unknown as DurableObjectNamespace;

    const stub = orgBillingFor("company-42", namespace);
    expect(lookedUpNames).toEqual([tenantKey({ orgId: "company-42" })]);
    expect(lookedUpNames[0]).toBe("org:company-42");
    expect(lookedUpNames[0].split(":")).toHaveLength(2);
    expect(stub).toBe(rpcStub);

    const usage = await stub.usage("2026-05");
    expect(usage.used).toBe(0);
  });
});
