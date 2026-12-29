import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerEventTools } from "../src/event-tools";

vi.mock("../src/postgres", () => ({
  forTenant: async (_tenant: unknown, _url: string, operation: (db: unknown) => Promise<unknown>) => operation({ query: async () => ({ rows: [] }) })
}));

async function call(method: string, params: Record<string, unknown>) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-protocol-test", version: "1.0.0" });
    registerEventTools(server, { orgId: "demo", userId: "worker", role: "staff" }, "unused");
    return server;
  }, { route: "/mcp" });
  const response = await handler.fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } }
    } } })
  }));
  const body = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream") ? body.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim() : body;
  return JSON.parse(json ?? "{}") as { result?: Record<string, unknown>; error?: unknown };
}

describe("Events over MCP", () => {
  it("lists the three stock events", async () => {
    const result = await call("events/list", {});
    expect(result.error).toBeUndefined();
    expect(result.result?.events).toEqual(expect.arrayContaining(["stock.low", "po.approved", "delivery.received"].map((name) => expect.objectContaining({ name, delivery: ["poll"] }))));
  });
  it("starts a poll with a cursor", async () => {
    const result = await call("events/poll", { name: "stock.low", arguments: {}, cursor: null });
    expect(result.error).toBeUndefined();
    expect(result.result).toMatchObject({ resultType: "complete", events: [], cursor: expect.any(String) });
  });
});
