import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerEventTools } from "../src/event-tools";

const query = vi.hoisted(() => vi.fn());
vi.mock("../src/postgres", () => ({
  forTenant: async (_tenant: unknown, _url: string, operation: (db: { query: typeof query }) => Promise<unknown>) => operation({ query })
}));

function handlers() {
  const methods = new Map<string, (params: Record<string, unknown>) => Promise<Record<string, unknown>>>();
  const server = { server: { registerCapabilities: vi.fn(), setRequestHandler: (name: string, _schema: unknown, handler: (params: Record<string, unknown>) => Promise<Record<string, unknown>>) => methods.set(name, handler) }, registerTool: vi.fn() };
  registerEventTools(server as unknown as McpServer, { orgId: "demo", userId: "user", role: "staff" }, "unused");
  return methods;
}

describe("event polling", () => {
  it("starts at the current position without replaying old events", async () => {
    query.mockResolvedValueOnce({ rows: [{ created_at: "2026-12-01T12:00:00Z", event_id: "e1" }] });
    const result = await handlers().get("events/poll")!({ name: "stock.low", cursor: null, maxEvents: 25 });
    expect(result).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });
    expect(typeof result.cursor).toBe("string");
  });

  it("returns a page and resumes from its last event", async () => {
    const methods = handlers();
    query.mockResolvedValueOnce({ rows: [] });
    const initial = await methods.get("events/poll")!({ name: "stock.low", cursor: null, maxEvents: 1 });
    query.mockResolvedValueOnce({ rows: [
      { event_id: "e2", name: "stock.low", created_at: "2027-01-01T12:00:00Z", user_id: "user", request_id: "r1", payload: { sku: "A" } },
      { event_id: "e3", name: "stock.low", created_at: "2027-01-01T13:00:00Z", user_id: "user", request_id: "r2", payload: { sku: "B" } }
    ] });
    const page = await methods.get("events/poll")!({ name: "stock.low", cursor: initial.cursor, maxEvents: 1 });
    expect(page).toMatchObject({ hasMore: true, events: [{ eventId: "e2", name: "stock.low", timestamp: "2027-01-01T12:00:00.000Z" }] });
    expect(page.cursor).not.toBe(initial.cursor);
  });
});
