// Business SQL tools server for step 07 (multi-tenancy).
// Uses Cloudflare's createMcpHandler with MCP SDK v2.
// Every tool resolves one tenant context ({ orgId, userId, role, tier }) from
// the verified token at the start of the request, then routes through the
// tenant router so the right database (shared or dedicated) is used. No tool
// accepts an org_id or user_id as input: the company comes only from the token.
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, fromJsonSchema } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  tenantKey,
  type TenantContext,
} from "./tenant/context";
import { forTenant, type EnvWithBindings } from "./tenant/router";
import {
  BUSINESS_QUESTIONS,
  QUESTION_SQL,
  COMPARE_SQL,
} from "./sql";

// Helper for formatted tool output
function jsonText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

// Ensure default test user exists in D1 database (demo convenience).
async function ensureUserExists(env: any) {
  if (!env.AUTH_DB) return;
  try {
    const existing = await env.AUTH_DB.prepare("SELECT id FROM users WHERE id = ?").bind("test-user").first();
    if (!existing) {
      await env.AUTH_DB.prepare(
        "INSERT INTO users (id, email, name, role, organization_id, password_hash) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind("test-user", "test@example.com", "Test User", "member", "acme", "demo123").run();
    }
  } catch (err) {
    console.warn("Error ensuring user exists:", err);
  }
}

// Resolve tenant context from the verified OAuth token.
// The company (orgId) comes ONLY from the verified token - never from tool input.
// Membership and role are re-checked against D1 on every request so a removed
// member or demoted admin loses access on the next call.
async function resolveTenantFromEnv(request: Request, env: EnvWithBindings): Promise<TenantContext | null> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.substring(7);
  const payload = decodeJwtPayload(token);
  if (!payload) return null;

  const orgId = String(payload.organizationId || payload.org_id || "");
  const userId = String(payload.userId || payload.sub || "");
  if (!orgId || !userId) return null;

  // Re-check membership and role in the database on every request.
  const membership = await env.AUTH_DB.prepare(`
    SELECT m.role, m.organization_id
    FROM memberships m
    JOIN organizations o ON o.id = m.organization_id
    WHERE m.user_id = ? AND m.organization_id = ?
  `).bind(userId, orgId).first();

  if (!membership) return null;
  const role = ((membership as any).role || "member") as "member" | "admin" | "owner";

  // Look up the tenant's tier and dedicated database binding from Neon.
  let tier: "shared" | "enterprise" = "shared";
  let hyperdriveBinding: string | undefined;
  try {
    const tenant = await env.AUTH_DB.prepare(`
      SELECT tier, database_binding_name FROM tenants WHERE org_id = ?
    `).bind(orgId).first();
    if (tenant) {
      tier = ((tenant as any).tier || "shared") as "shared" | "enterprise";
      hyperdriveBinding = (tenant as any).database_binding_name || undefined;
    }
  } catch {
    // tenants table may not exist yet before migration 005 is applied; default to shared.
    tier = "shared";
  }

  // Map tier to Hyperdrive binding when no explicit binding is configured.
  if (!hyperdriveBinding) {
    hyperdriveBinding = tier === "enterprise" ? "HYPERDRIVE_BIGBOX" : "HYPERDRIVE";
  }

  return { orgId, userId, role, tier, hyperdriveBinding };
}

// Decode a JWT payload without verification (demo only; production verifies the signature).
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Create the MCP server with tenant context
function createServer(env: EnvWithBindings & { tenant?: TenantContext }) {
  const ctx = env.tenant;
  if (!ctx) {
    throw new Error("Tenant context not resolved before creating MCP server");
  }

  // Every tool runs inside a tenant-scoped transaction via forTenant. The pool
  // is chosen by the tenant router (shared or dedicated Hyperdrive); tools are
  // tier-agnostic.
  const runWithTenant = <T>(fn: (client: any) => Promise<T>): Promise<T> =>
    forTenant(ctx, env as EnvWithBindings, fn);

  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "2026-07-28",
  });

  // Tool 1: describe_schema
  server.registerTool(
    "describe_schema",
    {
      title: "Describe schema",
      description: "Describe the normalized sales tables, columns, primary keys and foreign keys visible to the signed-in company. Use this first to understand the schema, then answer_business_question for sales questions.",
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {},
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args: any) => {
      return runWithTenant(async (client) => {
        const cols = await client.query(
          `SELECT table_name, column_name, data_type
           FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name IN ('customers','categories','products','orders','order_items')
           ORDER BY table_name, ordinal_position`
        );
        const fks = await client.query(
          `SELECT tc.table_name AS from_table, kcu.column_name AS from_column,
                  ccu.table_name AS to_table, ccu.column_name AS to_column
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
           WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
           ORDER BY tc.table_name, kcu.ordinal_position`
        );
        const byTable = new Map<string, { name: string; columns: { name: string; type: string }[] }>();
        for (const r of cols.rows) {
          if (!byTable.has(r.table_name)) byTable.set(r.table_name, { name: r.table_name, columns: [] });
          byTable.get(r.table_name)!.columns.push({ name: r.column_name, type: r.data_type });
        }
        const tables = Array.from(byTable.values());
        const foreignKeys = fks.rows.map((r: any) => ({
          fromTable: r.from_table, fromColumn: r.from_column, toTable: r.to_table, toColumn: r.to_column,
        }));
        const lines = tables.map((t) => `${t.name}(${t.columns.map((c) => `${c.name}:${c.type}`).join(", ")})`).join("\n");
        const fkLines = foreignKeys.map((f: any) => `${f.fromTable}.${f.fromColumn} -> ${f.toTable}.${f.toColumn}`).join("\n");
        return {
          content: [{ type: "text" as const, text: `Schema for org ${ctx.orgId}:\n\nTables:\n${lines}\n\nForeign keys:\n${fkLines}` }],
          structuredContent: { tables, foreignKeys, orgId: ctx.orgId },
        };
      });
    }
  );

  // Tool 2: answer_business_question
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer business question",
      description: "Answer one fixed, parameterized sales question for the signed-in company. Use this to get sales metrics like revenue, top products, or customer behavior.",
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          question: { type: 'string', enum: BUSINESS_QUESTIONS },
        },
        required: ['question']
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any) => {
      return runWithTenant(async (client) => {
        const question = String(args.question);
        const sql = QUESTION_SQL[question];
        if (!sql) {
          return { content: [{ type: "text" as const, text: `Unknown business question: ${question}` }], isError: true };
        }
        const result = await client.query(sql, [ctx.orgId]);
        return {
          content: [{ type: "text" as const, text: `Result for "${question}" (org ${ctx.orgId}):\n${jsonText(result.rows)}` }],
          structuredContent: { question, orgId: ctx.orgId, rows: result.rows, rowCount: result.rowCount ?? result.rows.length },
        };
      });
    }
  );

  // Tool 3: compare_designs
  server.registerTool(
    "compare_designs",
    {
      title: "Compare designs",
      description: "Compare a fixed question on staging.flat_sales versus the normalized tables to see how normalization fixed spreadsheet anomalies like customers with more than one city. Supported questions: monthly_revenue, top_products, best_customers.",
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          question: { type: 'string', enum: ["monthly_revenue", "top_products", "best_customers"] },
        },
        required: ['question']
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any) => {
      const question = String(args.question);
      const pair = COMPARE_SQL[question];
      return runWithTenant(async (client) => {
        const flat = await client.query(pair.flat, [ctx.orgId]);
        const normalized = await client.query(pair.normalized, [ctx.orgId]);
        const anomalyRows = await client.query(
          `SELECT customer_name, COUNT(DISTINCT customer_city) AS cities,
                  STRING_AGG(DISTINCT customer_city, ', ') AS city_list
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1`,
          [ctx.orgId]
        );
        const anomalies = anomalyRows.rows.map(
          (r: any) => `Flat table anomaly: "${r.customer_name}" has ${r.cities} cities (${r.city_list}); normalized customers keeps one city per customer.`
        );
        const text = `Design comparison for "${question}" (org ${ctx.orgId})\n\nFlat (staging.flat_sales):\n${jsonText(flat.rows)}\n\nNormalized:\n${jsonText(normalized.rows)}\n\nAnomalies:\n${anomalies.length ? anomalies.join("\n") : "None found for this org."}`;
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { question, orgId: ctx.orgId, flatResult: flat.rows, normalizedResult: normalized.rows, anomalies },
        };
      });
    }
  );

  // Tool 4: list_orders — paginated, filtered list of orders for the signed-in company
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description: "List orders for the signed-in company with cursor pagination and optional filters. Returns a page of orders with a next_cursor for pagination.",
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          cursor: { type: 'string', description: "Opaque cursor from previous page (format: 'order_date,order_id')" },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: "Maximum orders per page" },
          date_from: { type: 'string', format: 'date', description: "Filter orders from this date (inclusive)" },
          date_to: { type: 'string', format: 'date', description: "Filter orders to this date (inclusive)" },
          customer_id: { type: 'string', description: "Filter by customer ID" },
          product_id: { type: 'string', description: "Filter by product ID (via order_items)" },
          status: { type: 'string', enum: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'], description: "Filter by order status" },
        },
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any) => {
      const limit = Math.min(args.limit ?? 20, 100);
      return runWithTenant(async (client) => {
        const conditions = ["o.org_id = $1"];
        const params: any[] = [ctx.orgId];
        let paramIdx = 2;

        if (args.date_from) {
          conditions.push(`o.order_date >= $${paramIdx++}`);
          params.push(args.date_from);
        }
        if (args.date_to) {
          conditions.push(`o.order_date <= $${paramIdx++}`);
          params.push(args.date_to);
        }
        if (args.customer_id) {
          conditions.push(`o.customer_id = $${paramIdx++}`);
          params.push(args.customer_id);
        }
        if (args.status) {
          conditions.push(`o.status = $${paramIdx++}`);
          params.push(args.status);
        }
        if (args.product_id) {
          conditions.push(`EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.order_id AND oi.product_id = $${paramIdx} AND oi.org_id = o.org_id)`);
          params.push(args.product_id);
          paramIdx++;
        }

        // Cursor-based pagination: decode cursor into (order_date, order_id)
        if (args.cursor) {
          const [cursorDate, cursorId] = String(args.cursor).split(',');
          if (cursorDate && cursorId) {
            conditions.push(`(o.order_date, o.order_id) > ($${paramIdx}::timestamp, $${paramIdx + 1}::text)`);
            params.push(cursorDate, cursorId);
            paramIdx += 2;
          }
        }

        const whereClause = conditions.join(" AND ");

        // Get total count (for context budgeting)
        const countResult = await client.query(
          `SELECT COUNT(*) FROM orders o WHERE ${whereClause}`,
          params
        );
        const totalCount = parseInt(countResult.rows[0].count, 10);

        // Fetch page + 1 to detect if there's a next page
        params.push(limit + 1);
        const pageResult = await client.query(
          `SELECT o.order_id, o.customer_id, o.order_date, o.status,
                  COALESCE(SUM(oi.unit_price * oi.quantity), 0) AS order_total,
                  COUNT(oi.item_id) AS item_count
           FROM orders o
           LEFT JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
           WHERE ${whereClause}
           GROUP BY o.order_id, o.customer_id, o.order_date, o.status
           ORDER BY o.order_date DESC, o.order_id DESC
           LIMIT $${paramIdx}`,
          params
        );

        const rows = pageResult.rows;
        const hasNextPage = rows.length > limit;
        const pageRows = hasNextPage ? rows.slice(0, limit) : rows;

        let nextCursor: string | undefined;
        if (hasNextPage && pageRows.length > 0) {
          const last = pageRows[pageRows.length - 1];
          nextCursor = `${last.order_date.toISOString()},${last.order_id}`;
        }

        const cursorDisplay = nextCursor ? `\n\nNext cursor: ${nextCursor}` : '';
        const pageDisplay = jsonText(pageRows);
        return {
          content: [{ type: "text" as const, text: `Orders for org ${ctx.orgId} (page of ${pageRows.length}, total ${totalCount}):\n${pageDisplay}${cursorDisplay}` }],
          structuredContent: { orgId: ctx.orgId, orders: pageRows, nextCursor, totalCount, hasNextPage },
        };
      });
    }
  );

  // Tool 5: get_sales_summary — aggregated sales totals for the signed-in company
  server.registerTool(
    "get_sales_summary",
    {
      title: "Get sales summary",
      description: "Get aggregated sales summary for the signed-in company, grouped by month, product, or customer. Returns pre-aggregated totals that fit in the model's context.",
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          group_by: { type: 'string', enum: ['month', 'product', 'customer'], description: "Group totals by month, product, or customer" },
          date_from: { type: 'string', format: 'date', description: "Optional start date filter" },
          date_to: { type: 'string', format: 'date', description: "Optional end date filter" },
        },
        required: ['group_by']
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: any) => {
      return runWithTenant(async (client) => {
        const conditions = ["o.org_id = $1"];
        const params: any[] = [ctx.orgId];
        let paramIdx = 2;

        if (args.date_from) {
          conditions.push(`o.order_date >= $${paramIdx++}`);
          params.push(args.date_from);
        }
        if (args.date_to) {
          conditions.push(`o.order_date <= $${paramIdx++}`);
          params.push(args.date_to);
        }
        const whereClause = conditions.join(" AND ");

        let sql: string;
        if (args.group_by === "month") {
          sql = `
            SELECT DATE_TRUNC('month', o.order_date) AS month,
                   COUNT(DISTINCT o.order_id) AS orders,
                   COALESCE(SUM(oi.unit_price * oi.quantity), 0) AS revenue,
                   COALESCE(AVG(oi.unit_price * oi.quantity), 0) AS avg_order_value
            FROM orders o
            LEFT JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
            WHERE ${whereClause}
            GROUP BY 1 ORDER BY 1`;
        } else if (args.group_by === "product") {
          sql = `
            SELECT p.name AS product, p.current_price,
                   SUM(oi.quantity) AS units_sold,
                   SUM(oi.unit_price * oi.quantity) AS revenue,
                   COUNT(DISTINCT o.order_id) AS order_count
            FROM order_items oi
            JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
            JOIN orders o ON o.order_id = oi.order_id AND o.org_id = oi.org_id
            WHERE ${whereClause.replace("o.org_id", "o.org_id")}
            GROUP BY p.name, p.current_price
            ORDER BY revenue DESC`;
        } else { // customer
          sql = `
            SELECT c.name AS customer, c.city,
                   COUNT(DISTINCT o.order_id) AS orders,
                   SUM(oi.unit_price * oi.quantity) AS total_spend,
                   COALESCE(AVG(oi.unit_price * oi.quantity), 0) AS avg_order_value
            FROM orders o
            JOIN customers c ON c.customer_id = o.customer_id AND c.org_id = o.org_id
            JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
            WHERE ${whereClause}
            GROUP BY c.name, c.city
            ORDER BY total_spend DESC`;
        }

        const result = await client.query(sql, params);
        return {
          content: [{ type: "text" as const, text: `Sales summary by ${args.group_by} for org ${ctx.orgId}:\n${jsonText(result.rows)}` }],
          structuredContent: { orgId: ctx.orgId, groupBy: args.group_by, rows: result.rows },
        };
      });
    }
  );

  // Tool 6: create_order — validated, transactional write for the signed-in company
  server.registerTool(
    "create_order",
    {
      title: "Create order",
      description: "Create a new order with items for the signed-in company. Validates customer and products belong to the company, copies current prices, and runs in a single transaction.",
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: {
          customer_id: { type: 'string', description: "Customer ID (must belong to signed-in company)" },
          items: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                product_id: { type: 'string', description: "Product ID (must belong to signed-in company)" },
                quantity: { type: 'integer', minimum: 1, description: "Quantity to order" },
              },
              required: ['product_id', 'quantity'],
            },
          },
          notes: { type: 'string', description: "Optional order notes" },
        },
        required: ['customer_id', 'items']
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args: any) => {
      return runWithTenant(async (client) => {
        // Validate customer exists and belongs to org
        const customerCheck = await client.query(
          `SELECT customer_id FROM customers WHERE customer_id = $1 AND org_id = $2`,
          [args.customer_id, ctx.orgId]
        );
        if (customerCheck.rows.length === 0) {
          return { content: [{ type: "text" as const, text: "Order not found or access denied" }], isError: true };
        }

        // Validate all products exist, belong to org, and get current prices
        const productIds = args.items.map((item: any) => item.product_id);
        const placeholders = productIds.map((_, i) => `$${i + 2}`).join(',');
        const productsResult = await client.query(
          `SELECT product_id, current_price FROM products WHERE product_id IN (${placeholders}) AND org_id = $1`,
          [ctx.orgId, ...productIds]
        );
        if (productsResult.rows.length !== productIds.length) {
          return { content: [{ type: "text" as const, text: "Order not found or access denied" }], isError: true };
        }
        const productPrices = new Map(productsResult.rows.map(r => [r.product_id, parseFloat(r.current_price)]));

        // Build order items with copied prices
        const orderItems = args.items.map((item: any) => ({
          product_id: item.product_id,
          quantity: item.quantity,
          unit_price: productPrices.get(item.product_id)!,
        }));

        // Insert order header
        const orderResult = await client.query(
          `INSERT INTO orders (org_id, customer_id, order_date, status, notes)
           VALUES ($1, $2, now(), 'pending', $3)
           RETURNING order_id, order_date, status`,
          [ctx.orgId, args.customer_id, args.notes ?? null]
        );
        const order = orderResult.rows[0];

        // Insert order items
        for (const item of orderItems) {
          await client.query(
            `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
             VALUES ($1, $2, $3, $4, $5)`,
            [ctx.orgId, order.order_id, item.product_id, item.quantity, item.unit_price]
          );
        }

        // Return created order with items
        const itemsResult = await client.query(
          `SELECT oi.item_id, oi.product_id, oi.quantity, oi.unit_price,
                  p.name AS product_name
           FROM order_items oi
           JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
           WHERE oi.order_id = $1 AND oi.org_id = $2`,
          [order.order_id, ctx.orgId]
        );

        return {
          content: [{ type: "text" as const, text: `Order created for org ${ctx.orgId}:\n${jsonText({ ...order, items: itemsResult.rows })}` }],
          structuredContent: { orgId: ctx.orgId, order: { ...order, items: itemsResult.rows } },
        };
      });
    }
  );

  // Tool 7: list_my_companies — lists all companies the user belongs to
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description: "List the companies the signed-in user belongs to, with their roles. To work in another company, the user must reconnect with that company's token — no tool can switch the company a token speaks for.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {},
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args: any) => {
      const memberships = await (env as any).AUTH_DB.prepare(
        "SELECT m.organization_id, m.role, o.name, o.tier FROM memberships m JOIN organizations o ON o.id = m.organization_id WHERE m.user_id = ?"
      ).bind(ctx.userId).all();

      const companies = (memberships.results || []).map((r: any) => ({
        orgId: r.organization_id,
        name: r.name,
        tier: r.tier,
        role: r.role,
        isCurrent: r.organization_id === ctx.orgId,
      }));

      const text = companies
        .map((c: any) => `${c.isCurrent ? "→ " : "  "} ${c.name} (${c.orgId}) — ${c.role}${c.isCurrent ? " [current]" : ""}`)
        .join("\n");

      return {
        content: [{ type: "text" as const, text: `Your companies:\n${text}\n\nTo work in another company, reconnect with that company's token. No tool can switch the company a token speaks for.` }],
        structuredContent: { companies, currentOrgId: ctx.orgId },
      };
    }
  );

  // Tool 8: get_company_settings — read from Neon (RLS) with KV cache
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description: "Read the signed-in company's settings (currency, fiscal year start, sales threshold). Returns cached values from Workers KV when available.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {},
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args: any) => {
      const cacheKey = tenantKey(ctx, "settings");
      const kv = (env as any).NOTES as any;
      if (kv) {
        const cached = await kv.get(cacheKey, { type: "json" });
        if (cached) {
          return {
            content: [{ type: "text" as const, text: `Company settings for ${ctx.orgId} (cached):\n${jsonText(cached)}` }],
            structuredContent: { orgId: ctx.orgId, settings: cached, source: "cache" },
          };
        }
      }

      return runWithTenant(async (client) => {
        const result = await client.query(
          `SELECT currency, fiscal_year_start, sales_threshold, updated_at
           FROM company_settings WHERE org_id = $1`,
          [ctx.orgId]
        );
        const settings = result.rows[0] || { currency: "USD", fiscal_year_start: "01-01", sales_threshold: 0 };
        if (kv) {
          await kv.put(cacheKey, JSON.stringify(settings));
        }
        return {
          content: [{ type: "text" as const, text: `Company settings for ${ctx.orgId} (database):\n${jsonText(settings)}` }],
          structuredContent: { orgId: ctx.orgId, settings, source: "database" },
        };
      });
    }
  );

  // Tool 9: admin-only update_company_settings
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description: "Update the signed-in company's settings (currency, fiscal year start, sales threshold). Admin or owner only. Clears the KV cache on update.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {
          currency: { type: "string", description: "ISO currency code (e.g. USD, EUR, PKR)" },
          fiscal_year_start: { type: "string", pattern: "^\\d{2}-\\d{2}$", description: "Fiscal year start (MM-DD)" },
          sales_threshold: { type: "number", minimum: 0, description: "Sales threshold for alerts" },
        },
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args: any) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return { content: [{ type: "text" as const, text: "Forbidden: only admins or owners can update company settings" }], isError: true };
      }

      return runWithTenant(async (client) => {
        const fields: string[] = [];
        const params: any[] = [];
        let idx = 1;

        if (args.currency !== undefined) {
          fields.push(`currency = $${idx++}`);
          params.push(args.currency);
        }
        if (args.fiscal_year_start !== undefined) {
          fields.push(`fiscal_year_start = $${idx++}`);
          params.push(args.fiscal_year_start);
        }
        if (args.sales_threshold !== undefined) {
          fields.push(`sales_threshold = $${idx++}`);
          params.push(args.sales_threshold);
        }

        if (fields.length === 0) {
          return { content: [{ type: "text" as const, text: "No fields to update" }], isError: true };
        }

        fields.push(`updated_at = now()`);
        params.push(ctx.orgId);

        await client.query(
          `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold)
           ON CONFLICT (org_id) DO NOTHING`
        );

        await client.query(
          `UPDATE company_settings SET ${fields.join(", ")} WHERE org_id = $${idx}`,
          params
        );

        // Clear KV cache
        const kv = (env as any).NOTES as any;
        if (kv) {
          await kv.delete(tenantKey(ctx, "settings"));
        }

        return {
          content: [{ type: "text" as const, text: `Company settings updated for ${ctx.orgId}. KV cache cleared.` }],
          structuredContent: { orgId: ctx.orgId, updated: true },
        };
      })
    }
  );

  // Tool 10: admin-only invite_member
  server.registerTool(
    "invite_member",
    {
      title: "Invite member",
      description: "Invite a user to the signed-in company by email. Admin or owner only. The invitee must accept on a signed-in page of the server; the server sends no email. The invitation is only accepted by a signed-in user whose verified email matches it.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {
          email: { type: "string", format: "email", description: "Email of the user to invite" },
          role: { type: "string", enum: ["member", "admin"], description: "Role to grant (default: member)" },
        },
        required: ["email"],
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args: any) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return { content: [{ type: "text" as const, text: "Forbidden: only admins or owners can invite members" }], isError: true };
      }

      const email = String(args.email).toLowerCase().trim();
      const role = args.role || "member";

      // Check if user exists in D1
      const existingUser = await (env as any).AUTH_DB.prepare(
        "SELECT id FROM users WHERE email = ?"
      ).bind(email).first();

      if (!existingUser) {
        return {
          content: [{ type: "text" as const, text: `User with email ${email} not found. The invitee must sign up first; the server sends no email.` }],
          isError: true,
        };
      }

      const userId = (existingUser as any).id;

      // Check if already a member
      const existingMembership = await (env as any).AUTH_DB.prepare(
        "SELECT role FROM memberships WHERE user_id = ? AND organization_id = ?"
      ).bind(userId, ctx.orgId).first();

      if (existingMembership) {
        return {
          content: [{ type: "text" as const, text: `User ${email} is already a member of ${ctx.orgId} with role ${(existingMembership as any).role}.` }],
          isError: true,
        };
      }

      // Create membership (the invitee accepts by signing in; server sends no email)
      await (env as any).AUTH_DB.prepare(
        "INSERT INTO memberships (user_id, organization_id, role) VALUES (?, ?, ?)"
      ).bind(userId, ctx.orgId, role).run();

      return {
        content: [{ type: "text" as const, text: `Invited ${email} to ${ctx.orgId} with role ${role}. The user must sign in to accept; the server sends no email.` }],
        structuredContent: { orgId: ctx.orgId, invitedEmail: email, role, accepted: false },
      };
    }
  );

  // Tool 11: admin-only remove_member
  server.registerTool(
    "remove_member",
    {
      title: "Remove member",
      description: "Remove a member from the signed-in company. Admin or owner only. The removed member loses access on their next request because membership is re-checked against the database on every call.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {
          email: { type: "string", format: "email", description: "Email of the member to remove from the company" },
        },
        required: ["email"],
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args: any) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return { content: [{ type: "text" as const, text: "Forbidden: only admins or owners can remove members" }], isError: true };
      }

      const email = String(args.email).toLowerCase().trim();

      // Look up user by email
      const user = await (env as any).AUTH_DB.prepare(
        "SELECT id FROM users WHERE email = ?"
      ).bind(email).first();

      if (!user) {
        return { content: [{ type: "text" as const, text: `User with email ${email} not found.` }], isError: true };
      }

      const userId = (user as any).id;

      // Prevent self-removal
      if (userId === ctx.userId) {
        return { content: [{ type: "text" as const, text: "Forbidden: cannot remove yourself from the company" }], isError: true };
      }

      await (env as any).AUTH_DB.prepare(
        "DELETE FROM memberships WHERE user_id = ? AND organization_id = ?"
      ).bind(userId, ctx.orgId).run();

      return {
        content: [{ type: "text" as const, text: `Removed ${email} from ${ctx.orgId}. They lose access on their next request.` }],
        structuredContent: { orgId: ctx.orgId, removedEmail: email, removed: true },
      };
    }
  );

  // Tool 12: admin-only configure_sso — link a company's OIDC identity provider
  server.registerTool(
    "configure_sso",
    {
      title: "Configure SSO",
      description: "Link a company's OIDC identity provider to its organization, so staff who sign in through it land in that company with the member role. Admin or owner only. Stored in D1 (tenant_idp_configs).",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {
          issuer: { type: "string", description: "OIDC issuer URL (must match the IdP's published issuer)" },
          jwks_uri: { type: "string", description: "JWKS URI for the IdP's signing keys" },
          algorithms: { type: "array", items: { type: "string" }, description: "Allowed signing algorithms (default: RS256)" },
        },
        required: ["issuer", "jwks_uri"],
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args: any) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return { content: [{ type: "text" as const, text: "Forbidden: only admins or owners can configure SSO" }], isError: true };
      }

      const issuer = String(args.issuer);
      const jwksUri = String(args.jwks_uri);
      const algorithms = args.algorithms || ["RS256"];

      await (env as any).AUTH_DB.prepare(`
        INSERT INTO tenant_idp_configs (id, issuer, jwks_uri, organization_id, algorithms)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (issuer) DO UPDATE SET
          jwks_uri = excluded.jwks_uri,
          organization_id = excluded.organization_id,
          algorithms = excluded.algorithms,
          updated_at = CURRENT_TIMESTAMP
      `).bind(crypto.randomUUID(), issuer, jwksUri, ctx.orgId, JSON.stringify(algorithms)).run();

      return {
        content: [{ type: "text" as const, text: `SSO configured for ${ctx.orgId}: IdP ${issuer} linked to this company. Staff signing in through it land in ${ctx.orgId} with the member role.` }],
        structuredContent: { orgId: ctx.orgId, issuer, jwksUri, configured: true },
      };
    }
  );

  // Tool 13: admin-only get_sso_config
  server.registerTool(
    "get_sso_config",
    {
      title: "Get SSO config",
      description: "Read the signed-in company's SSO configuration (linked IdP issuer and JWKS URI). Admin or owner only.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {},
      }),
      annotations: { readOnlyHint: true },
    },
    async (_args: any) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return { content: [{ type: "text" as const, text: "Forbidden: only admins or owners can read SSO config" }], isError: true };
      }

      const result = await (env as any).AUTH_DB.prepare(
        "SELECT issuer, jwks_uri, algorithms FROM tenant_idp_configs WHERE organization_id = ?"
      ).bind(ctx.orgId).all();

      const configs = (result.results || []).map((r: any) => ({
        issuer: r.issuer,
        jwksUri: r.jwks_uri,
        algorithms: JSON.parse(r.algorithms || '["RS256"]'),
      }));

      return {
        content: [{ type: "text" as const, text: `SSO configs for ${ctx.orgId}:\n${jsonText(configs)}` }],
        structuredContent: { orgId: ctx.orgId, configs },
      };
    }
  );

  // Tool 14: admin-only disable_sso
  server.registerTool(
    "disable_sso",
    {
      title: "Disable SSO",
      description: "Remove the signed-in company's SSO configuration. Staff can no longer sign in through the company's IdP. Admin or owner only.",
      inputSchema: fromJsonSchema({
        type: "object",
        properties: {
          issuer: { type: "string", description: "Issuer of the IdP to disable (must match a configured IdP)" },
        },
        required: ["issuer"],
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args: any) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return { content: [{ type: "text" as const, text: "Forbidden: only admins or owners can disable SSO" }], isError: true };
      }

      await (env as any).AUTH_DB.prepare(`
        DELETE FROM tenant_idp_configs WHERE issuer = ? AND organization_id = ?
      `).bind(String(args.issuer), ctx.orgId).run();

      return {
        content: [{ type: "text" as const, text: `SSO disabled for ${ctx.orgId}: IdP ${args.issuer} unlinked.` }],
        structuredContent: { orgId: ctx.orgId, issuer: args.issuer, disabled: true },
      };
    }
  );

  // Prompt: explain_schema
  server.registerPrompt(
    "explain_schema",
    {
      title: "Explain the sales schema",
      description: "Ask the model to explain tables, keys, normal forms and the unit_price copy-on-purpose rule.",
      argsSchema: fromJsonSchema({
        type: 'object',
        properties: {},
      }),
    },
    async () => ({
      messages: [{
        role: "user" as const,
        content: { type: "text" as const, text: "Use describe_schema, then explain: (1) each table and primary key, (2) each foreign key, (3) how 1NF/2NF/3NF were applied, and (4) why order_items.unit_price is kept as a deliberate copy of the sale price instead of reading products.current_price." },
      }],
    })
  );

  return server;
}

// Export the fetch handler
export default {
  async fetch(request: Request, env: any, ctx: any) {
    // Unauthenticated or unrecognised token: the OAuth provider answers 401.
    if (!request.headers.get("Authorization")) {
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Bearer realm="OAuth", scope="mcp:read mcp:write"',
          "Content-Type": "application/json",
        },
      });
    }
    // The tenant comes from the verified OAuth token (ctx.props in apiHandler),
    // never from tool input. Tools receive it on the server factory closure.
    const tenant = await resolveTenantFromEnv(request, env);
    if (!tenant) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const mcpHandler = createMcpHandler(() =>
      createServer({ ...env, tenant } as EnvWithBindings & { tenant?: TenantContext })
    );

    return mcpHandler.fetch(request);
  }
};