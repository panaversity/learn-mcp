import { McpServer, InMemoryTransport, type JSONRPCMessage } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant/tenant.js";
import { registerEventsProtocol } from "../src/events/protocol.js";
import { encodeCursor, EVENTS_EXTENSION_ID } from "../src/events/events.js";
import type { UserState } from "../src/user-state.js";

const SECRET = "whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const eventRows = [
  { event_id: "a-1", org_id: "org-a", name: "order.created", occurred_at: "2026-01-01T00:00:00.000Z", data: { order_id: "a-1", total: 10, customer_name: "A" }, seq: 1 },
  { event_id: "b-1", org_id: "org-b", name: "order.created", occurred_at: "2026-01-01T00:00:00.000Z", data: { order_id: "b-1", total: 20, customer_name: "B" }, seq: 1 },
];
const subscriptions = new Map<string, Record<string, unknown>>();

function fixture(orgId: string, member = true) {
  const tenant: TenantContext = { orgId, userId: `user-${orgId}`, role: "member" };
  const stateSubs = new Map<string, import("../src/events/subscriptions.js").EventSubscription>();
  const state = {
    listEventSubscriptions: async () => [...stateSubs.values()],
    addEventSubscription: async (sub: import("../src/events/subscriptions.js").EventSubscription) => { stateSubs.set(sub.id, sub); return [...stateSubs.values()]; },
    removeEventSubscription: async (id: string) => { stateSubs.delete(id); return [...stateSubs.values()]; },
  } as unknown as Pick<UserState, "listEventSubscriptions" | "addEventSubscription" | "removeEventSubscription">;
  const authDb = { prepare: () => ({ bind: () => ({ first: async () => member ? { id: "member" } : null }) }) } as unknown as D1Database;
  const connect = async () => {
    let scopedOrg = "";
    return {
      async end() {},
      async query(sql: string, params: unknown[] = []) {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
        if (sql.includes("set_config")) { scopedOrg = String(params[0]); return { rows: [] }; }
        if (sql.includes("COALESCE(MAX(seq)")) {
          const max = eventRows.filter((row) => row.org_id === scopedOrg && (!params[1] || row.name === params[1])).reduce((n, row) => Math.max(n, row.seq), 0);
          return { rows: [{ m: max }] };
        }
        if (sql.includes("FROM events") && sql.includes("ORDER BY seq ASC")) {
          const [org, after, name, _age, limit] = params as [string, number, string | null, number | null, number];
          const rows = eventRows.filter((row) => row.org_id === org && row.seq > after && (!name || row.name === name)).sort((a, b) => a.seq - b.seq).slice(0, limit);
          return { rows };
        }
        if (sql.includes("INSERT INTO event_subscriptions")) {
          const key = `${String(params[1])}:${String(params[0])}`;
          subscriptions.set(key, { id: params[0], org_id: params[1], user_id: params[2], name: params[3], callback_url: params[5] });
          return { rows: [] };
        }
        if (sql.includes("DELETE FROM event_subscriptions")) {
          const key = `${String(params[0])}:${String(params[1])}`;
          const row = subscriptions.get(key);
          if (row?.user_id === params[2]) { subscriptions.delete(key); return { rows: [{ id: params[1] }] }; }
          return { rows: [] };
        }
        throw new Error(`Unhandled test SQL: ${sql}`);
      },
    };
  };
  const server = new McpServer({ name: "events-test", version: "1" });
  registerEventsProtocol(server, { authDb, tenant, connect, state, verifyEndpoint: async () => ({ ok: true, retryable: false }) });
  return { tenant, stateSubs, server };
}

async function request(server: McpServer, method: string, params: Record<string, unknown>, id = 1): Promise<Record<string, unknown>> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await clientTransport.start();
  try {
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), 2000);
      clientTransport.onmessage = (message: JSONRPCMessage) => {
        if ("id" in message && message.id === id) { clearTimeout(timer); resolve(message as unknown as Record<string, unknown>); }
      };
      void clientTransport.send({ jsonrpc: "2.0", id, method, params } as JSONRPCMessage).catch(reject);
    });
  } finally { await clientTransport.close(); await server.close(); }
}

describe("MCP Events protocol handlers", () => {
  it("advertises Events and lists only implemented poll/webhook modes", async () => {
    const f = fixture("org-a");
    expect(f.server.server.getCapabilities().extensions).toHaveProperty(EVENTS_EXTENSION_ID);
    const response = await request(f.server, "events/list", {});
    const result = (response.result as { events: Array<{ delivery: string[] }> });
    expect(result.events).toHaveLength(2);
    expect(result.events[0].delivery).toEqual(["poll", "webhook"]);
  });

  it("poll cursor starts at the current position, then returns only the authenticated company's events", async () => {
    const f = fixture("org-a");
    const start = await request(f.server, "events/poll", { name: "order.created", cursor: null });
    expect((start.result as { events: unknown[] }).events).toEqual([]);
    const page = await request(f.server, "events/poll", { name: "order.created", cursor: encodeCursor({ seq: 0 }) }, 2);
    console.log("poll response", JSON.stringify(page));
    const events = (page.result as { events: Array<{ eventId: string }> }).events;
    expect(events.map((event) => event.eventId)).toEqual(["a-1"]);
  });

  it("creates, refreshes idempotently, and removes a webhook subscription", async () => {
    const f = fixture("org-a");
    const params = { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: "https://hooks.example.test/events", secret: SECRET }, ttlMs: 60000 };
    const first = await request(f.server, "events/subscribe", params);
    expect(first.result).toMatchObject({ resultType: "complete", refreshBefore: expect.any(String) });
    const second = await request(f.server, "events/subscribe", params, 2);
    expect((second.result as { id: string }).id).toBe((first.result as { id: string }).id);
    expect(f.stateSubs.size).toBe(1);
    const removed = await request(f.server, "events/unsubscribe", { name: params.name, arguments: {}, delivery: { url: params.delivery.url } }, 3);
    expect(removed.result).toMatchObject({ resultType: "complete" });
    expect(f.stateSubs.size).toBe(0);
  });

  it("rejects revoked membership and cannot unsubscribe another company's subscription", async () => {
    const a = fixture("org-a");
    const params = { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: "https://hooks.example.test/events", secret: SECRET } };
    await request(a.server, "events/subscribe", params);
    const b = fixture("org-b");
    const denied = await request(b.server, "events/unsubscribe", { name: params.name, arguments: {}, delivery: { url: params.delivery.url } });
    expect((denied.error as { code: number }).code).toBe(-32023);
    expect(a.stateSubs.size).toBe(1);
    const revoked = fixture("org-a", false);
    const authError = await request(revoked.server, "events/poll", { name: "order.created", cursor: null });
    expect((authError.error as { code: number }).code).toBe(-32024);
  });
});
