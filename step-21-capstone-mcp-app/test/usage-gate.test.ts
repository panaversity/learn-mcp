import { beforeEach, describe, expect, it, vi } from "vitest";
import { installUsageGate } from "../src/usage-gate";

const mocks = vi.hoisted(() => ({ getPlan: vi.fn(), takeUnits: vi.fn() }));
vi.mock("../src/billing", () => ({ getCompanyBilling: mocks.getPlan }));
vi.mock("../src/org-billing", () => ({ billingPeriod: () => "2026-12", orgBillingFor: () => ({ takeUnits: mocks.takeUnits }) }));

const input = {
  tenant: { orgId: "demo", userId: "worker", role: "staff" as const },
  databaseUrl: "local", orgBilling: {} as DurableObjectNamespace, tool: "list_products"
};

describe("company usage gate", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getPlan.mockResolvedValue({ monthlyUnits: 100 });
  });

  it("charges one unit for a product call", async () => {
    mocks.takeUnits.mockResolvedValue({ allowed: true, used: 1, remaining: 99 });
    await expect(installUsageGate(input)).resolves.toEqual({ allowed: true, used: 1, remaining: 99 });
    expect(mocks.getPlan).toHaveBeenCalledWith({ orgId: "demo", databaseUrl: "local" });
    expect(mocks.takeUnits).toHaveBeenCalledWith({ period: "2026-12", limit: 100, cost: 1, tool: "list_products" });
  });

  it("returns the exhausted allowance", async () => {
    mocks.takeUnits.mockResolvedValue({ allowed: false, used: 100, limit: 100 });
    await expect(installUsageGate(input)).resolves.toEqual({ allowed: false, used: 100, limit: 100 });
  });

  it("checks plan controls at zero cost", async () => {
    mocks.takeUnits.mockResolvedValue({ allowed: true, used: 100, remaining: 0 });
    await expect(installUsageGate({ ...input, tool: "get_my_plan", cost: 0 })).resolves.toEqual({ allowed: true, used: 100, remaining: 0 });
    expect(mocks.takeUnits).toHaveBeenCalledWith({ period: "2026-12", limit: 100, cost: 0, tool: "get_my_plan" });
  });
});
