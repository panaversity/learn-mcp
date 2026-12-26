import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../../src/auth";
import { forTenant, withPostgresClient } from "../../src/postgres";
import initialAuthMigration from "../../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../../migrations/0003_tenants.sql?raw";

const BUSINESS_TABLES = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
  "normalization.sales_1nf",
  "normalization.orders_2nf",
  "normalization.products_2nf",
  "normalization.order_items_2nf",
  "public.sales_reports"
] as const;

const COMPANY_A = "demo-stockroom";
const COMPANY_B = "rls-matrix-company-b";
const USER_B = "rls-matrix-user-b";
let tokenB = "";
let companyADemoCustomerId = "";
let companyADemoProductId = "";

type McpResponse = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
};

async function callAs(token: string, name: string, args: Record<string, unknown>): Promise<McpResponse> {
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
    .bind(USER_B, "Matrix Company B User", "matrix-b@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(COMPANY_B, "Matrix Company B", "rls-matrix-company-b", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("matrix-b-member", COMPANY_B, USER_B, "member", now).run();

  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: USER_B, iss: issuer, aud: resource, azp: "step6-rls-vitest", orgId: COMPANY_B, scope: "sales:read sales:write" } }
  });
  tokenB = signed.token;

  const conn = env.HYPERDRIVE.connectionString;
  const refsA = await forTenant({ orgId: COMPANY_A }, conn, async (client) => {
    const cust = await client.query<{ customer_id: string }>(
      "SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1",
      [COMPANY_A]
    );
    const prod = await client.query<{ product_id: string }>(
      "SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1",
      [COMPANY_A]
    );
    return { customerId: cust.rows[0]!.customer_id, productId: prod.rows[0]!.product_id };
  });
  companyADemoCustomerId = refsA.customerId;
  companyADemoProductId = refsA.productId;

  await forTenant({ orgId: COMPANY_B }, conn, async (client) => {
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
       VALUES ($1, 'cus-matrix-b', 'Matrix Buyer B', 'buyer-b@matrix.test', 'Karachi')
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [COMPANY_B]
    );
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       VALUES ($1, 'cat-matrix-b', 'matrix-category')
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [COMPANY_B]
    );
    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, name, current_price)
       VALUES ($1, 'prd-matrix-b', 'cat-matrix-b', 'Matrix Scanner B', 99.00)
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [COMPANY_B]
    );
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
       VALUES ($1, 'SO-MATRIX-B-1', 'cus-matrix-b', DATE '2025-06-15')
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [COMPANY_B]
    );
    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       VALUES ($1, 'SO-MATRIX-B-1', 1, 'prd-matrix-b', 2, 99.00)
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [COMPANY_B]
    );
  });
});

afterAll(async () => {
  const conn = env.HYPERDRIVE.connectionString;
  await forTenant({ orgId: COMPANY_B }, conn, async (client) => {
    await client.query("DELETE FROM public.order_items WHERE org_id = $1", [COMPANY_B]);
    await client.query("DELETE FROM public.orders WHERE org_id = $1", [COMPANY_B]);
    await client.query("DELETE FROM public.products WHERE org_id = $1", [COMPANY_B]);
    await client.query("DELETE FROM public.categories WHERE org_id = $1", [COMPANY_B]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1", [COMPANY_B]);
  });
});

describe("RLS metadata & Lesson 19.10 gap closures (live DB)", () => {
  it("forces RLS for all roles on all 11 business tables and blocks TRUNCATE / unsafe views / functions", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    await withPostgresClient(conn, async (client) => {
      const rlsRows = await client.query<{
        table_name: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(`
        SELECT n.nspname || '.' || c.relname AS table_name,
               c.relrowsecurity,
               c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname || '.' || c.relname = ANY($1::text[])
        ORDER BY table_name
      `, [BUSINESS_TABLES]);

      expect(rlsRows.rows).toHaveLength(BUSINESS_TABLES.length);
      for (const row of rlsRows.rows) {
        expect(row.relrowsecurity, `${row.table_name} must enable RLS`).toBe(true);
        expect(row.relforcerowsecurity, `${row.table_name} must FORCE RLS`).toBe(true);
      }

      const policyRows = await client.query<{
        table_name: string;
        cmd: string;
        roles: string[];
        qual: string | null;
        with_check: string | null;
      }>(`
        SELECT schemaname || '.' || tablename AS table_name, cmd, roles, qual, with_check
        FROM pg_policies
        WHERE schemaname || '.' || tablename = ANY($1::text[])
      `, [BUSINESS_TABLES]);

      expect(policyRows.rows.length).toBeGreaterThanOrEqual(BUSINESS_TABLES.length);
      for (const policy of policyRows.rows) {
        expect(policy.roles).toContain("public");
        expect(policy.qual).toContain("app.tenant_id");
        expect(policy.with_check).toContain("app.tenant_id");
        expect(policy.with_check?.trim().toLowerCase()).not.toBe("true");
      }

      const truncPrivs = await client.query<{ table_name: string; can_truncate: boolean }>(`
        SELECT t AS table_name,
               has_table_privilege('stockroom_connector', t, 'TRUNCATE') AS can_truncate
        FROM unnest($1::text[]) AS t
      `, [BUSINESS_TABLES]);
      for (const row of truncPrivs.rows) {
        expect(row.can_truncate, `stockroom_connector must not TRUNCATE ${row.table_name}`).toBe(false);
      }

      const secDefFunctions = await client.query<{ fn_name: string }>(`
        SELECT n.nspname || '.' || p.proname AS fn_name
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('public', 'staging', 'normalization')
          AND p.prosecdef = true
          AND has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')
      `);
      // Step 20's two narrow webhook lookups are the only permitted SECURITY
      // DEFINER functions: each returns just a company ID for one Stripe ID so
      // the unauthenticated webhook can find the tenant under forced RLS.
      const allowedDefiners = new Set([
        "public.billing_company_for_checkout_session",
        "public.billing_company_for_subscription"
      ]);
      expect(secDefFunctions.rows.filter((row) => !allowedDefiners.has(row.fn_name))).toHaveLength(0);

      const unsafeViews = await client.query<{ rel_name: string }>(`
        SELECT n.nspname || '.' || c.relname AS rel_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'staging', 'normalization')
          AND (
            c.relkind = 'm'
            OR (c.relkind = 'v' AND NOT COALESCE('security_invoker=true' = ANY(c.reloptions), false))
          )
          AND has_table_privilege('stockroom_connector', c.oid, 'SELECT')
      `);
      expect(unsafeViews.rows).toHaveLength(0);

      await expect(client.query("TRUNCATE TABLE public.orders")).rejects.toThrow();
    });
  });

  it("fails closed on every business table when queried outside forTenant (no app.tenant_id)", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    await withPostgresClient(conn, async (client) => {
      for (const table of BUSINESS_TABLES) {
        const res = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
        expect(res.rows[0]?.count, `${table} leaked rows when app.tenant_id was unset`).toBe(0);
      }

      await expect(
        client.query(
          `INSERT INTO public.categories (org_id, category_id, name)
           VALUES ($1, 'cat-unscoped', 'Unscoped')`,
          [COMPANY_A]
        )
      ).rejects.toThrow();
    });
  });
});

describe("cross-tenant data matrix across tables and MCP tools (live DB)", () => {
  it("isolates all 11 tables and rejects cross-tenant writes via WITH CHECK", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    await forTenant({ orgId: COMPANY_B }, conn, async (client) => {
      for (const table of BUSINESS_TABLES) {
        const leaked = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM ${table} WHERE org_id = $1`,
          [COMPANY_A]
        );
        expect(leaked.rows[0]?.count, `${table} leaked ${COMPANY_A} rows to ${COMPANY_B}`).toBe(0);
      }

      await client.query("SAVEPOINT cross_tenant_insert");
      await expect(
        client.query(
          `INSERT INTO public.categories (org_id, category_id, name)
           VALUES ($1, 'cat-cross-tenant', 'Cross Tenant')`,
          [COMPANY_A]
        )
      ).rejects.toThrow();
      await client.query("ROLLBACK TO SAVEPOINT cross_tenant_insert");

      const updated = await client.query(
        "UPDATE public.customers SET city = 'Tampered' WHERE org_id = $1",
        [COMPANY_A]
      );
      expect(updated.rowCount).toBe(0);

      const deleted = await client.query(
        "DELETE FROM public.orders WHERE org_id = $1",
        [COMPANY_A]
      );
      expect(deleted.rowCount).toBe(0);
    });
  });

  it("keeps every MCP tool isolated to Company B and returns identical not-found errors", async () => {
    const [ordersRes, summaryRes, questionRes, compareRes] = await Promise.all([
      callAs(tokenB, "list_orders", {
        fromDate: "2025-01-01",
        toDate: "2025-12-31",
        limit: 50
      }),
      callAs(tokenB, "get_sales_summary", {
        groupBy: "month",
        year: 2025,
        limit: 12
      }),
      callAs(tokenB, "answer_business_question", {
        question: "monthly_revenue",
        year: 2025
      }),
      callAs(tokenB, "compare_designs", {
        question: "monthly_revenue",
        year: 2025
      })
    ]);

    expect(ordersRes.result?.isError).not.toBe(true);
    const orders = (ordersRes.result?.structuredContent as { orders: Array<{ orderId: string }> }).orders;
    expect(orders.map((o) => o.orderId)).toEqual(["SO-MATRIX-B-1"]);

    expect(summaryRes.result?.isError).not.toBe(true);
    const totals = (summaryRes.result?.structuredContent as {
      totals: { orderCount: number; unitsSold: number; totalRevenue: number };
    }).totals;
    expect(totals).toEqual({ orderCount: 1, unitsSold: 2, totalRevenue: 198 });

    expect(questionRes.result?.isError).not.toBe(true);
    expect(questionRes.result?.structuredContent?.rows).toEqual([{ month: "2025-06", revenue: 198 }]);

    expect(compareRes.result?.isError).not.toBe(true);
    expect(compareRes.result?.structuredContent?.flatRows).toEqual([]);
    expect(compareRes.result?.structuredContent?.normalizedRows).toEqual([{ month: "2025-06", revenue: 198 }]);

    const [
      missingCustomerRes,
      otherCompanyCustomerRes,
      missingProductRes,
      otherCompanyProductRes
    ] = await Promise.all([
      callAs(tokenB, "create_order", {
        customerId: "cus-missing-xyz",
        items: [{ productId: "prd-matrix-b", quantity: 1 }]
      }),
      callAs(tokenB, "create_order", {
        customerId: companyADemoCustomerId,
        items: [{ productId: "prd-matrix-b", quantity: 1 }]
      }),
      callAs(tokenB, "create_order", {
        customerId: "cus-matrix-b",
        items: [{ productId: "prd-missing-xyz", quantity: 1 }]
      }),
      callAs(tokenB, "create_order", {
        customerId: "cus-matrix-b",
        items: [{ productId: companyADemoProductId, quantity: 1 }]
      })
    ]);

    expect(missingCustomerRes.result?.isError).toBe(true);
    expect(otherCompanyCustomerRes.result?.isError).toBe(true);
    expect(otherCompanyCustomerRes.result?.content?.[0]?.text).toBe(
      missingCustomerRes.result?.content?.[0]?.text
    );

    expect(missingProductRes.result?.isError).toBe(true);
    expect(otherCompanyProductRes.result?.isError).toBe(true);
    expect(otherCompanyProductRes.result?.content?.[0]?.text).toBe(
      missingProductRes.result?.content?.[0]?.text
    );
  }, 60000);
});
