import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../../src/auth";
import { forTenant } from "../../src/postgres";
import initialAuthMigration from "../../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../../migrations/0003_tenants.sql?raw";

type OrderSummary = {
  orderId: string;
  orderedAt: string;
  customerId: string;
  customerName: string;
  lineCount: number;
  totalUnits: number;
  totalAmount: number;
};

type McpResponse = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
};

const userId = "step6-db-demo-user";
const orgId = "demo-stockroom";
let token = "";

async function callTool(name: string, args: Record<string, unknown>): Promise<McpResponse> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: args }
    })
  }));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(userId, "Demo Stockroom Tester", "demo-tester@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Demo Stockroom", "demo-stockroom", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("demo-stockroom-member", orgId, userId, "member", now).run();

  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: userId, iss: issuer, aud: resource, azp: "step6-db-vitest", orgId, scope: "sales:read sales:write" } }
  });
  token = signed.token;
});

describe("list_orders & get_sales_summary (live DB)", () => {
  it("pages through orders with cursor pagination without duplicates or gaps", async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;

    while (true) {
      const response = await callTool("list_orders", {
        fromDate: "2025-01-01",
        toDate: "2025-12-31",
        limit: 50,
        ...(cursor ? { cursor } : {})
      });
      expect(response.result?.isError).not.toBe(true);
      const data = response.result?.structuredContent as {
        orders: OrderSummary[];
        hasMore: boolean;
        nextCursor: string | null;
      };
      pages += 1;
      expect(data.orders.length).toBeGreaterThan(0);
      expect(data.orders.length).toBeLessThanOrEqual(50);
      for (const order of data.orders) {
        expect(seen.has(order.orderId)).toBe(false);
        seen.add(order.orderId);
      }
      if (!data.hasMore) {
        expect(data.nextCursor).toBeNull();
        break;
      }
      expect(data.nextCursor).toBeTruthy();
      cursor = data.nextCursor!;
    }

    expect(pages).toBeGreaterThanOrEqual(5);
    expect(seen.size).toBeGreaterThanOrEqual(243);
  });

  it("filters orders by customer and product", async () => {
    const byCustomer = await callTool("list_orders", {
      customer: "Amina Yusuf",
      fromDate: "2025-01-01",
      toDate: "2025-12-31",
      limit: 10
    });
    expect(byCustomer.result?.isError).not.toBe(true);
    const customerOrders = (byCustomer.result?.structuredContent as { orders: OrderSummary[] }).orders;
    expect(customerOrders.length).toBeGreaterThan(0);
    expect(customerOrders.every((o) => o.customerName === "Amina Yusuf")).toBe(true);

    const byProduct = await callTool("list_orders", {
      product: "Thermal Label Roll",
      limit: 10
    });
    expect(byProduct.result?.isError).not.toBe(true);
    const productOrders = (byProduct.result?.structuredContent as { orders: OrderSummary[] }).orders;
    expect(productOrders.length).toBeGreaterThan(0);
  });

  it("computes sales summaries by month, product, and customer matching answer_business_question", async () => {
    const [monthlySummary, monthlyAnswer, productSummary, customerSummary] = await Promise.all([
      callTool("get_sales_summary", { groupBy: "month", year: 2025, limit: 12 }),
      callTool("answer_business_question", { question: "monthly_revenue", year: 2025 }),
      callTool("get_sales_summary", { groupBy: "product", year: 2025, limit: 10 }),
      callTool("get_sales_summary", { groupBy: "customer", year: 2025, limit: 10 })
    ]);

    expect(monthlySummary.result?.isError).not.toBe(true);
    expect(monthlyAnswer.result?.isError).not.toBe(true);
    expect(productSummary.result?.isError).not.toBe(true);
    expect(customerSummary.result?.isError).not.toBe(true);

    const summaryMonths = (monthlySummary.result?.structuredContent as {
      rows: Array<{ month: string; revenue: number }>;
      totals: { orderCount: number; unitsSold: number; totalRevenue: number };
    });
    const answerMonths = (monthlyAnswer.result?.structuredContent as {
      rows: Array<{ month: string; revenue: number }>;
    });

    expect(summaryMonths.totals.orderCount).toBeGreaterThanOrEqual(243);
    expect(summaryMonths.rows.map((r) => ({ month: r.month, revenue: r.revenue }))).toEqual(answerMonths.rows);
    expect((productSummary.result?.structuredContent as { rows: unknown[] }).rows.length).toBeGreaterThan(0);
    expect((customerSummary.result?.structuredContent as { rows: unknown[] }).rows.length).toBeGreaterThan(0);
  });

  it("creates an order atomically with catalog current_price and rolls back on missing product/customer", async () => {
    const connectionString = env.HYPERDRIVE.connectionString;
    const seedRefs = await forTenant({ orgId }, connectionString, async (client) => {
      const cust = await client.query<{ customer_id: string }>(
        "SELECT customer_id FROM public.customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1",
        [orgId]
      );
      const prods = await client.query<{ product_id: string; current_price: string }>(
        "SELECT product_id, current_price FROM public.products WHERE org_id = $1 ORDER BY product_id LIMIT 2",
        [orgId]
      );
      return { customerId: cust.rows[0]!.customer_id, products: prods.rows };
    });

    const missingCustomer = await callTool("create_order", {
      customerId: "cus-does-not-exist",
      orderedAt: "2026-01-15",
      items: [{ productId: seedRefs.products[0]!.product_id, quantity: 2 }]
    });
    expect(missingCustomer.result?.isError).toBe(true);
    expect(missingCustomer.result?.content?.[0]?.text).toBe("Customer not found.");

    const missingProduct = await callTool("create_order", {
      customerId: seedRefs.customerId,
      orderedAt: "2026-01-15",
      items: [
        { productId: seedRefs.products[0]!.product_id, quantity: 1 },
        { productId: "prd-does-not-exist", quantity: 3 }
      ]
    });
    expect(missingProduct.result?.isError).toBe(true);
    expect(missingProduct.result?.content?.[0]?.text).toBe("One or more products were not found.");

    const orderCountOnDateBefore = await forTenant({ orgId }, connectionString, async (client) => {
      const r = await client.query<{ count: string }>(
        "SELECT count(*) FROM public.orders WHERE org_id = $1 AND ordered_at = DATE '2026-01-15'",
        [orgId]
      );
      return Number(r.rows[0]!.count);
    });
    expect(orderCountOnDateBefore).toBe(0);

    let createdOrderId: string | undefined;
    try {
      const created = await callTool("create_order", {
        customerId: seedRefs.customerId,
        orderedAt: "2026-01-15",
        items: [
          { productId: seedRefs.products[0]!.product_id, quantity: 2 },
          { productId: seedRefs.products[1]!.product_id, quantity: 3 }
        ]
      });
      expect(created.result?.isError).not.toBe(true);
      const payload = created.result?.structuredContent as {
        orderId: string;
        orderedAt: string;
        lineCount: number;
        totalUnits: number;
        totalAmount: number;
        items: Array<{ lineNumber: number; productId: string; unitPrice: number; quantity: number }>;
      };
      createdOrderId = payload.orderId;
      expect(payload.orderedAt).toBe("2026-01-15");
      expect(payload.lineCount).toBe(2);
      expect(payload.totalUnits).toBe(5);
      expect(payload.items[0]!.unitPrice).toBe(Number(seedRefs.products[0]!.current_price));
      expect(payload.items[1]!.unitPrice).toBe(Number(seedRefs.products[1]!.current_price));

      const listed = await callTool("list_orders", {
        fromDate: "2026-01-15",
        toDate: "2026-01-15",
        limit: 5
      });
      const listedOrders = (listed.result?.structuredContent as { orders: OrderSummary[] }).orders;
      expect(listedOrders.some((o) => o.orderId === createdOrderId)).toBe(true);
    } finally {
      if (createdOrderId) {
        await forTenant({ orgId }, connectionString, async (client) => {
          await client.query("DELETE FROM public.order_items WHERE org_id = $1 AND order_id = $2", [orgId, createdOrderId]);
          await client.query("DELETE FROM public.orders WHERE org_id = $1 AND order_id = $2", [orgId, createdOrderId]);
        });
      }
    }
  });

  it("records an audit entry with no arguments or result text", async () => {
    // Margin for clock skew between this test and the Neon server's now().
    const startedAt = new Date(Date.now() - 2_000).toISOString();
    const response = await callTool("list_orders", { limit: 1 });
    expect(response.result?.isError).not.toBe(true);

    // The audit write runs after the response (waitUntil), so poll for it.
    type AuditRow = { user_id: string; tool: string; outcome: string; duration_ms: number };
    const deadline = Date.now() + 15_000;
    let row: AuditRow | undefined;
    while (Date.now() < deadline && !row) {
      row = await forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
        const r = await client.query<AuditRow>(
          `SELECT user_id, tool, outcome, duration_ms FROM public.audit_log
           WHERE org_id = $1 AND tool = $2 AND called_at >= $3
           ORDER BY called_at DESC LIMIT 1`,
          [orgId, "list_orders", startedAt]
        );
        return r.rows[0];
      });
      if (!row) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(row).toBeDefined();
    expect(row!.user_id).toBe(userId);
    expect(row!.outcome).toBe("ok");
    expect(row!.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("lets the connector replace policy passages under RLS", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    const documentId = `policy-test-${crypto.randomUUID()}`;
    const embedding = JSON.stringify(new Array(1024).fill(0.1));

    // The exact operations add_policy_document needs: insert the real column,
    // then delete this company's old passages. Both must be granted and RLS-safe.
    await forTenant({ orgId }, conn, async (client) => {
      await client.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, $2, 1, 'test passage', $3::vector)`,
        [orgId, documentId, embedding]
      );
      await client.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, documentId]);
    });

    const remaining = await forTenant({ orgId }, conn, async (client) => {
      const r = await client.query<{ count: string }>(
        "SELECT count(*) FROM policy_passages WHERE org_id = $1 AND document_id = $2",
        [orgId, documentId]
      );
      return Number(r.rows[0]!.count);
    });
    expect(remaining).toBe(0);
  });
});
