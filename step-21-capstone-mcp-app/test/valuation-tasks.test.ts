import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerValuationTools } from "../src/valuation-tools";

const query = vi.hoisted(() => vi.fn());
vi.mock("../src/postgres", () => ({
  forTenant: async (_tenant: unknown, _url: string, operation: (db: { query: typeof query }) => Promise<unknown>) => operation({ query }),
  safePostgresErrorSummary: () => "Error"
}));
vi.mock("../src/user-state", () => ({ checkWriteLimit: async () => ({ allowed: true }) }));

function setup() {
  type Handler = (params: Record<string, unknown>, ctx?: unknown) => Promise<Record<string, unknown>>;
  const methods = new Map<string, Handler>();
  const tools = new Map<string, Handler>();
  const workflow = { create: vi.fn().mockResolvedValue({}), get: vi.fn().mockResolvedValue({ status: async () => ({ status: "running" }), terminate: async () => ({}) }) };
  const server = {
    server: { registerCapabilities: vi.fn(), setRequestHandler: (name: string, _schema: unknown, handler: Handler) => methods.set(name, handler) },
    registerTool: (name: string, _schema: unknown, handler: Handler) => tools.set(name, handler)
  };
  registerValuationTools(server as unknown as McpServer, { orgId: "demo", userId: "manager", role: "manager" }, "unused", workflow, {} as DurableObjectNamespace);
  return { methods, tools, workflow };
}

describe("valuation tasks", () => {
  it("returns a plain run reference for clients without Tasks", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const { tools, workflow } = setup();
    const result = await tools.get("start_valuation_report")!({ periodStart: "2026-12-01", periodEnd: "2026-12-31" }, { mcpReq: { envelope: {} } });
    expect(result.structuredContent).toMatchObject({ status: "running" });
    expect(workflow.create).toHaveBeenCalledOnce();
  });

  it("returns a task handle when the client declares Tasks", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const { tools } = setup();
    const result = await tools.get("start_valuation_report")!({ periodStart: "2026-12-01", periodEnd: "2026-12-31" }, { mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } } } });
    expect(result).toMatchObject({ resultType: "task", status: "working", taskId: expect.any(String) });
  });

  it("reports a published valuation through tasks/get", async () => {
    query.mockResolvedValueOnce({ rows: [{ run_id: "v1", user_id: "manager", status: "published", report_uri: "urn:valuation:v1", summary: { stockValue: "12.00" }, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" }] });
    const result = await setup().methods.get("tasks/get")!({ taskId: "v1" });
    expect(result).toMatchObject({ resultType: "complete", status: "completed", result: { structuredContent: { runId: "v1", summary: { stockValue: "12.00" } } } });
  });
});
