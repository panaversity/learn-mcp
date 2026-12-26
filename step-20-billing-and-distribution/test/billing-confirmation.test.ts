import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { createConfirmations } from "../src/confirmations";
import { forTenant } from "../src/postgres";
import { registerReportTools } from "../src/report-tools";
import type { ToolTenantContext } from "../src/tenant";

const ORG_ID = "report-cost-confirm-test-org";
const tenant: ToolTenantContext = { orgId: ORG_ID, userId: "report-cost-confirm-user", role: "admin" };

function fakeServer() {
  const handlers = new Map<string, (args: unknown, ctx: ServerContext) => unknown>();
  const server = {
    registerTool(name: string, _config: unknown, cb: (args: unknown, ctx: ServerContext) => unknown) {
      handlers.set(name, cb);
      return { name };
    },
    server: {
      getClientCapabilities: () => undefined
    }
  } as unknown as McpServer;
  return { server, handlers };
}

function contextWithElicitation(supported: boolean): ServerContext {
  return {
    mcpReq: {
      requestState: () => undefined,
      envelope: supported
        ? { "io.modelcontextprotocol/clientCapabilities": { elicitation: {} } }
        : {}
    }
  } as unknown as ServerContext;
}

describe("large-cost report confirmation", () => {
  it("asks for form-mode confirmation stating the share of the monthly limit", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    await forTenant(tenant, conn, async (client) => {
      await client.query(
        `INSERT INTO public.company_plans (org_id, plan_id) VALUES ($1, 'free')
         ON CONFLICT (org_id) DO NOTHING`,
        [ORG_ID]
      );
    });

    const { server, handlers } = fakeServer();
    (server.server.getClientCapabilities as () => unknown) = () => ({ elicitation: {} });
    registerReportTools(server, tenant, conn, env.SALES_REPORT_WORKFLOW, env.USER_STATE, createConfirmations(tenant), true);

    const result = await handlers.get("start_sales_report")!(
      { year: 2025 },
      contextWithElicitation(true)
    ) as {
      inputRequests?: Record<string, { params?: { message?: string; requestedSchema?: unknown } }>;
      requestState?: string;
    };

    const request = result.inputRequests?.confirm;
    expect(request).toBeDefined();
    expect(result.requestState).toBeTruthy();
    expect(request?.params?.message).toContain("25 of the 50 monthly usage units");
    expect(request?.params?.message).toContain("50%");
    expect(request?.params?.requestedSchema).toBeDefined();
  }, 20000);

  it("falls back to a sealed token for clients without elicitation", async () => {
    const { server, handlers } = fakeServer();
    registerReportTools(
      server,
      tenant,
      env.HYPERDRIVE.connectionString,
      env.SALES_REPORT_WORKFLOW,
      env.USER_STATE,
      createConfirmations(tenant),
      true
    );

    const result = await handlers.get("start_sales_report")!(
      { year: 2025 },
      contextWithElicitation(false)
    ) as { isError?: boolean; content: Array<{ text: string }> };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Confirmation required");
    expect(result.content[0].text).toContain("confirmationToken");
    expect(result.content[0].text).toContain("25 of the 50 monthly usage units");
  }, 20000);
});
