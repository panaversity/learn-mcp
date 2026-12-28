// Step 13: the three report tools are registered with tenant-scoped schemas and correct annotations.
// A fake McpServer records registrations; no database or Workflow is touched at registration time.
import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerSalesReportTools, type SalesReportToolEnv } from "../src/workflows/sales-report-tools.js";
import type { TenantContext } from "../src/tenant/tenant.js";

interface Registered { name: string; config: { annotations?: Record<string, unknown>; inputSchema?: unknown }; }

function fakeServer(): { server: McpServer; tools: Registered[] } {
  const tools: Registered[] = [];
  const server = {
    registerTool(name: string, config: Registered["config"]) { tools.push({ name, config }); },
  } as unknown as McpServer;
  return { server, tools };
}

const env = {} as unknown as SalesReportToolEnv;
const tenant: TenantContext = { orgId: "org-a", userId: "user-1", role: "admin", tier: "shared" };

describe("Step 13 sales-report tool registration", () => {
  it("registers start, status and approve", () => {
    const { server, tools } = fakeServer();
    registerSalesReportTools(server, env, tenant);
    expect(tools.map((t) => t.name).sort()).toEqual(["approve_report", "get_report_status", "start_sales_report"]);
  });

  it("marks status read-only and start/approve as writes", () => {
    const { server, tools } = fakeServer();
    registerSalesReportTools(server, env, tenant);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.config.annotations ?? {}]));
    expect(byName["get_report_status"]?.readOnlyHint).toBe(true);
    expect(byName["start_sales_report"]?.readOnlyHint).toBe(false);
    expect(byName["approve_report"]?.readOnlyHint).toBe(false);
    expect(byName["approve_report"]?.idempotentHint).toBe(true);
  });

  it("never takes tenant identity as tool input", () => {
    const { server, tools } = fakeServer();
    registerSalesReportTools(server, env, tenant);
    for (const tool of tools) {
      const shape = (tool.config.inputSchema as { shape?: Record<string, unknown> }).shape ?? {};
      expect(Object.keys(shape)).not.toContain("org_id");
      expect(Object.keys(shape)).not.toContain("user_id");
    }
  });
});
