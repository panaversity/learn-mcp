import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import {
  DASHBOARD_INTENTS,
  DASHBOARD_INTENT_GUIDE,
  type DashboardCard,
  type DashboardIntent,
} from "../src/dashboard";
import { WIDGET_URIS } from "../src/widgets";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";
import type { UserStateStore } from "../src/user-state";

/**
 * Step 19 without a browser: the checks that keep the dashboard generated, safe
 * and scoped.
 *
 * What they protect:
 * - every one of the ten intents produces cards, and only the kinds its guide
 *   promises (the composable vocabulary stays small);
 * - every query carries the caller's company as `$1`, and none of them writes;
 * - the empty states are screens, not errors, because a new company has no data;
 * - the text content stands on its own for a host without MCP Apps.
 */

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

const stubAuth = { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth;

type Call = { text: string; params: unknown[] };

/**
 * A database that answers the dashboard's fixed queries by shape, and records
 * every parameter it was handed. The numbers are small on purpose: a failure
 * message can quote them.
 */
function dashboardDb(): { db: Database; calls: Call[] } {
  const calls: Call[] = [];

  const answers = (text: string): Row[] => {
    // Per-user reads first: their tables are the most specific.
    if (text.includes("from public.imports")) {
      return [
        {
          import_id: "imp-1",
          created_by: identity.userId,
          status: "finished",
          total_rows: 10,
          batch_count: 1,
          done_rows: 9,
          failed_rows: 1,
        },
      ];
    }
    if (text.includes("from public.import_rows")) {
      // The count query and the list query read the same table.
      if (text.includes("count(*)")) return [{ failed: 1 }];
      return [{ row_no: 7, reason: "No customer with id C9 in Stockroom." }];
    }
    if (text.includes("from public.reports")) {
      return [
        {
          report_id: "rep-1",
          created_by: identity.userId,
          report_year: 2026,
          status: "published",
          current_step: "published",
          summary: {
            year: 2026,
            generated_at: "2026-11-01T00:00:00Z",
            totals: { orders: 4, lines: 8, units: 20, revenue: 1200 },
            by_month: [{ month: "2026-01", orders: 4, units: 20, revenue: 1200 }],
            top_products: [],
            top_customers: [],
            truncated: false,
          },
          approver_id: "user_taha",
          refusal_reason: null,
          error: null,
          created_at: "2026-11-01T00:00:00Z",
          updated_at: "2026-11-01T00:00:00Z",
          published_at: "2026-11-01T00:00:00Z",
        },
      ];
    }
    // The four headline numbers.
    if (text.includes("count(distinct o.customer_id)")) {
      return [{ revenue: 1200, orders: 4, customers: 3, units: 20 }];
    }
    // Monthly trend.
    if (text.includes("as month")) {
      return [
        { month: "2026-01", orders: 2, units: 10, revenue: 500 },
        { month: "2026-02", orders: 2, units: 10, revenue: 700 },
      ];
    }
    // Summary by product / customer.
    if (text.includes("p.name as product")) {
      return [
        { product: "Heater", category: "Home", orders: 2, units_sold: 6, revenue: 800 },
        { product: "Lamp", category: "Home", orders: 2, units_sold: 4, revenue: 400 },
      ];
    }
    if (text.includes("cu.name as customer")) {
      return [
        { customer: "Ayesha Traders", city: "Lahore", orders: 3, units: 15, revenue: 900 },
        { customer: "Bilal Stores", city: "Karachi", orders: 1, units: 5, revenue: 300 },
      ];
    }
    // answer_business_question: category mix and city breakdown.
    if (text.includes("c.name as category")) {
      return [{ category: "Home", units_sold: 10, orders: 4, revenue: 1200 }];
    }
    if (text.includes("group by cu.city")) {
      return [
        { city: "Lahore", customers: 2, orders: 3, revenue: 900 },
        { city: "Karachi", customers: 1, orders: 1, revenue: 300 },
      ];
    }
    // list_orders, which asks for one row more than the page.
    if (text.includes("left join public.order_items")) {
      return [
        {
          order_id: "ord-1",
          order_date: "2026-02-10",
          customer: "Ayesha Traders",
          city: "Lahore",
          lines: 2,
          units: 5,
          total: 700,
        },
      ];
    }
    return [];
  };

  const db: Database = {
    async forTenant(orgId, work) {
      const session: TenantSession = {
        orgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          calls.push({ text, params });
          return answers(text) as unknown as T[];
        },
      };
      return work(session);
    },
  };

  return { db, calls };
}

/** One MCP tool call through the real handler, the way a client sends it. */
async function callTool(
  db: Database,
  name: string,
  args: Record<string, unknown>,
  state: UserStateStore = memoryUserState(),
): Promise<{ text: string; structured: Record<string, unknown>; isError: boolean }> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity,
      db,
      state,
      queue: memoryQueue(),
      env: { CONFIRMATION_SECRET: "test-confirmation-secret" },
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    {} as Env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    result?: { content?: { type: string; text?: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  };

  const result = body.result ?? {};
  return {
    text: result.content?.find((block) => block.type === "text")?.text ?? "",
    structured: result.structuredContent ?? {},
    isError: result.isError === true,
  };
}

const cardsOf = (structured: Record<string, unknown>): DashboardCard[] =>
  (structured.cards ?? []) as DashboardCard[];

describe("open_dashboard", () => {
  it("is linked to the dashboard widget", async () => {
    const { db } = dashboardDb();
    const handler = createMcpHandler(() =>
      createStockroomServer({
        auth: stubAuth,
        identity,
        db,
        state: memoryUserState(),
        queue: memoryQueue(),
      }),
    );
    const response = await handler(
      new Request("http://localhost:8787/mcp", {
        method: "POST",
        headers: {
          host: "localhost:8787",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      {} as Env,
      {} as ExecutionContext,
    );

    const body = (await response.json()) as {
      result?: { tools?: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] };
    };
    const tool = body.result?.tools?.find((candidate) => candidate.name === "open_dashboard");
    expect(tool).toBeDefined();
    expect(tool?._meta?.ui?.resourceUri).toBe(WIDGET_URIS.dashboard);
  });

  it("offers exactly the ten documented intents", async () => {
    expect(DASHBOARD_INTENTS).toHaveLength(10);
    for (const intent of DASHBOARD_INTENTS) {
      expect(DASHBOARD_INTENT_GUIDE[intent].description.length).toBeGreaterThan(40);
    }
  });

  it.each(DASHBOARD_INTENTS)("builds %s from cards, inside the caller's company", async (intent) => {
    const { db, calls } = dashboardDb();
    const result = await callTool(db, "open_dashboard", { intent: intent as DashboardIntent });

    expect(result.isError).toBe(false);
    expect(result.structured.company).toBe(identity.orgName);
    expect(result.structured.intent).toBe(intent);

    const cards = cardsOf(result.structured);
    expect(cards.length).toBeGreaterThan(0);

    const allowed = new Set<string>(DASHBOARD_INTENT_GUIDE[intent as DashboardIntent].cards);
    for (const card of cards) {
      expect(allowed.has(card.kind)).toBe(true);
    }

    // Every read is a select with the company bound as the first parameter.
    // An empty draft is the one intent that needs no sales query at all.
    if (intent !== "draft_order") expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.params[0]).toBe(identity.orgId);
      expect(call.text.trimStart()).toMatch(/^select/i);
    }
  });

  it("puts the headline numbers on KPI cards", async () => {
    const { db } = dashboardDb();
    const result = await callTool(db, "open_dashboard", { intent: "revenue_overview" });
    const cards = cardsOf(result.structured);

    const revenue = cards.find((card) => card.kind === "kpi" && card.id === "revenue");
    const orders = cards.find((card) => card.kind === "kpi" && card.id === "orders");
    const average = cards.find((card) => card.kind === "kpi" && card.id === "average-order-value");

    expect(revenue).toMatchObject({ value: 1200, format: "money" });
    expect(orders).toMatchObject({ value: 4, format: "count" });
    // 1200 / 4, computed from the same period, not from a stored average.
    expect(average).toMatchObject({ value: 300, format: "money" });
  });

  it("draws the caller's draft from their Durable Object", async () => {
    const state = memoryUserState();
    await state.writeDraft({
      customer_id: "C1",
      items: [
        { product_id: "P1", quantity: 2 },
        { product_id: "P2", quantity: 1 },
      ],
      updated_at: "2026-12-04T10:00:00.000Z",
    });

    const { db, calls } = dashboardDb();
    const result = await callTool(db, "open_dashboard", { intent: "draft_order" }, state);
    const cards = cardsOf(result.structured);

    expect(cards.some((card) => card.kind === "table")).toBe(true);
    expect(result.text).toContain("C1");
    // The draft is not in Neon: this intent needs no sales query at all.
    expect(calls).toHaveLength(0);
  });

  it("shows the report's published totals when there are any", async () => {
    const { db } = dashboardDb();
    const result = await callTool(db, "open_dashboard", { intent: "report_status" });
    const cards = cardsOf(result.structured);

    expect(cards.filter((card) => card.kind === "kpi").map((card) => card.id)).toEqual([
      "report-revenue",
      "report-orders",
    ]);
    expect(result.text).toContain("Year-end report");
  });

  it("makes an empty state a card, not an error", async () => {
    const empty: Database = {
      async forTenant(_orgId, work) {
        return work({
          orgId: identity.orgId,
          async query<T extends Row = Row>() {
            return [] as T[];
          },
        } as TenantSession);
      },
    };

    for (const intent of ["sales_trend", "top_products", "recent_orders", "import_status"] as const) {
      const result = await callTool(empty, "open_dashboard", { intent });
      expect(result.isError).toBe(false);
      expect(cardsOf(result.structured).length).toBeGreaterThan(0);
    }
  });

  it("keeps the text content enough for a host without widgets", async () => {
    const { db } = dashboardDb();
    const result = await callTool(db, "open_dashboard", { intent: "top_products" });

    expect(result.text).toContain("Top products for Stockroom");
    expect(result.text).toContain("Heater");
    expect(result.text).toContain("$800.00");
  });
});
