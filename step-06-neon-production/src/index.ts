// Notes + Resources + Prompts MCP server for step 06-auth
// Uses Cloudflare's createMcpHandler with MCP SDK v2
// Features: notes tools (list_notes, get_note, create_note, delete_note)
// Adds: notes as resources (note://{id}) and summarize_notes prompt
// Notes stored in Workers KV (NOTES binding), not in Worker memory
// Server is stateless - factory builds fresh McpServer per request
// Sends listChanged notifications when notes list changes
// MCP auth: Cloudflare workers-oauth-provider with D1 for user/session storage
// Multi-tenancy: every user belongs to a company (tenant) with a role
// D1: Cloudflare D1 for user/session storage

import { McpServer } from "@modelcontextprotocol/server";
import { OAuthProvider, getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, fromJsonSchema } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getPool, withTenant } from "./db";
import {
  BUSINESS_QUESTIONS,
  QUESTION_SQL,
  COMPARE_SQL,
} from "./sql";

// OAuth identity helper
function getIdentityFromCtx(extra: any, env: any) {
  const props = extra?.authInfo?.extra?.props || {};
  return {
    userId: props.userId || props.sub || env.USER_ID || "unknown",
    orgId: props.organizationId || env.ORG_ID || "personal",
  };
}

// Helper for formatted tool output
function jsonText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

// Ensure default test user exists in D1 database
async function ensureUserExists(env: any) {
  if (!env.AUTH_DB) return;
  try {
    const existing = await env.AUTH_DB.prepare("SELECT id FROM users WHERE id = ?").bind("test-user").first();
    if (!existing) {
      await env.AUTH_DB.prepare(
        "INSERT INTO users (id, email, name, role, organization_id, password_hash) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind("test-user", "test@example.com", "Test User", "member", "org_001", "demo123").run();
    }
  } catch (err) {
    console.warn("Error ensuring user exists:", err);
  }
}

// Type for AUTH_DB environment binding
interface AuthEnv {
  AUTH_DB: any;
  OAUTH_KV: any;
  OAUTH_SECRET: string;
  NEON_DB_URL?: string;
  ORG_ID?: string;
  USER_ID?: string;
  USER_ROLE?: string;
}

function createServer(env: any) {
  const server = new McpServer({
    name: 'learn-mcp-step-06',
    version: '2026-07-28',
  })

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
    async (_args: any, extra: any) => {
      const { orgId } = getIdentityFromCtx(extra, env);
      const pool = getPool(env);
      return withTenant(pool, orgId, async (client) => {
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
          content: [{ type: "text" as const, text: `Schema for org ${orgId}:\n\nTables:\n${lines}\n\nForeign keys:\n${fkLines}` }],
          structuredContent: { tables, foreignKeys },
        };
      }).finally(() => pool.end());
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
    async (args: any, extra: any) => {
      const { orgId } = getIdentityFromCtx(extra, env);
      const question = String(args.question);
      const sql = QUESTION_SQL[question];
      if (!sql) {
        return { content: [{ type: "text" as const, text: `Unknown business question: ${question}` }], isError: true };
      }
      const pool = getPool(env);
      return withTenant(pool, orgId, async (client) => {
        const result = await client.query(sql, [orgId]);
        return {
          content: [{ type: "text" as const, text: `Result for "${question}" (org ${orgId}):\n${jsonText(result.rows)}` }],
          structuredContent: { question, orgId, rows: result.rows, rowCount: result.rowCount ?? result.rows.length },
        };
      }).finally(() => pool.end());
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
    async (args: any, extra: any) => {
      const { orgId } = getIdentityFromCtx(extra, env);
      const question = String(args.question);
      const pair = COMPARE_SQL[question];
      const pool = getPool(env);
      return withTenant(pool, orgId, async (client) => {
        const flat = await client.query(pair.flat, [orgId]);
        const normalized = await client.query(pair.normalized, [orgId]);
        const anomalyRows = await client.query(
          `SELECT customer_name, COUNT(DISTINCT customer_city) AS cities,
                  STRING_AGG(DISTINCT customer_city, ', ') AS city_list
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1`,
          [orgId]
        );
        const anomalies = anomalyRows.rows.map(
          (r: any) => `Flat table anomaly: "${r.customer_name}" has ${r.cities} cities (${r.city_list}); normalized customers keeps one city per customer.`
        );
        const text = `Design comparison for "${question}" (org ${orgId})\n\nFlat (staging.flat_sales):\n${jsonText(flat.rows)}\n\nNormalized:\n${jsonText(normalized.rows)}\n\nAnomalies:\n${anomalies.length ? anomalies.join("\n") : "None found for this org."}`;
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { question, orgId, flatResult: flat.rows, normalizedResult: normalized.rows, anomalies },
        };
      }).finally(() => pool.end());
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
    async (args: any, extra: any) => {
      const { orgId } = getIdentityFromCtx(extra, env);
      const limit = Math.min(args.limit ?? 20, 100);
      const pool = getPool(env);
      return withTenant(pool, orgId, async (client) => {
        const conditions = ["o.org_id = $1"];
        const params: any[] = [orgId];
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

        return {
          content: [{ type: "text" as const, text: `Orders for org ${orgId} (page of ${pageRows.length}, total ${totalCount}):\n${jsonText(pageRows)}${nextCursor ? `\n\nNext cursor: ${nextCursor}` : ''}` }],
          structuredContent: { orgId, orders: pageRows, nextCursor, totalCount, hasNextPage },
        };
      }).finally(() => pool.end());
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
    async (args: any, extra: any) => {
      const { orgId } = getIdentityFromCtx(extra, env);
      const pool = getPool(env);
      return withTenant(pool, orgId, async (client) => {
        const conditions = ["o.org_id = $1"];
        const params: any[] = [orgId];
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
            WHERE ${whereClause}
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
          content: [{ type: "text" as const, text: `Sales summary by ${args.group_by} for org ${orgId}:\n${jsonText(result.rows)}` }],
          structuredContent: { orgId, groupBy: args.group_by, rows: result.rows },
        };
      }).finally(() => pool.end());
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
    async (args: any, extra: any) => {
      const { orgId } = getIdentityFromCtx(extra, env);
      const pool = getPool(env);
      return withTenant(pool, orgId, async (client) => {
        // Validate customer exists and belongs to org
        const customerCheck = await client.query(
          `SELECT customer_id FROM customers WHERE customer_id = $1 AND org_id = $2`,
          [args.customer_id, orgId]
        );
        if (customerCheck.rows.length === 0) {
          return { content: [{ type: "text" as const, text: "Order not found or access denied" }], isError: true };
        }

        // Validate all products exist, belong to org, and get current prices
        const productIds = args.items.map((item: any) => item.product_id);
        const placeholders = productIds.map((_, i) => `$${i + 2}`).join(',');
        const productsResult = await client.query(
          `SELECT product_id, current_price FROM products WHERE product_id IN (${placeholders}) AND org_id = $1`,
          [orgId, ...productIds]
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
          [orgId, args.customer_id, args.notes ?? null]
        );
        const order = orderResult.rows[0];

        // Insert order items
        for (const item of orderItems) {
          await client.query(
            `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
             VALUES ($1, $2, $3, $4, $5)`,
            [orgId, order.order_id, item.product_id, item.quantity, item.unit_price]
          );
        }

        // Return created order with items
        const itemsResult = await client.query(
          `SELECT oi.item_id, oi.product_id, oi.quantity, oi.unit_price,
                  p.name AS product_name
           FROM order_items oi
           JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
           WHERE oi.order_id = $1 AND oi.org_id = $2`,
          [order.order_id, orgId]
        );

        return {
          content: [{ type: "text" as const, text: `Order created for org ${orgId}:\n${jsonText({ ...order, items: itemsResult.rows })}` }],
          structuredContent: { orgId, order: { ...order, items: itemsResult.rows } },
        };
      }).finally(() => pool.end());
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

  return server
}

// Export the fetch handler
export default {
  async fetch(request: Request, env: any, ctx: any) {
    const mcpHandler = createMcpHandler(() => createServer(env));
    const oauthProvider = new OAuthProvider({
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      // Accept URL-formatted client_ids (ChatGPT CIMD); fetched as metadata documents.
      // Requires the 'global_fetch_strictly_public' compatibility flag (set in cloudflare.config.ts).
      clientIdMetadataDocumentEnabled: true,
      clientIdMetadataDocumentFallback: true,
      resourceMetadata: {
        resource: "https://learn-mcp-step-06.sas4211.workers.dev/mcp",
        authorization_servers: ["https://learn-mcp-step-06.sas4211.workers.dev"],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:read", "mcp:write"],
      },
      apiRoute: "/mcp",
      apiHandler: {
        fetch: async (req: Request, envBinding: any, context: any) => {
          return mcpHandler.fetch(req, {
            authInfo: {
              token: 'validated',
              clientId: 'mcp-client',
              scopes: ['mcp:read', 'mcp:write'],
              extra: { props: context?.props || {} }
            }
          });
        }
      },
      defaultHandler: {
        fetch: async (req: Request, envBinding: any, context: any) => {
          const url = new URL(req.url);
          const pathname = url.pathname;
          const ORIGIN = url.origin;

          // Serve OAuth 2.1 Authorization Server Metadata (RFC 8414)
          if (pathname === "/.well-known/oauth-authorization-server") {
            return new Response(JSON.stringify({
              issuer: ORIGIN,
              authorization_endpoint: `${ORIGIN}/authorize`,
              token_endpoint: `${ORIGIN}/oauth/token`,
              registration_endpoint: `${ORIGIN}/oauth/register`,
              response_types_supported: ["code"],
              grant_types_supported: ["authorization_code", "refresh_token"],
              code_challenge_methods_supported: ["S256"],
              client_id_metadata_document_supported: true,
              token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"]
            }), { headers: { "Content-Type": "application/json" } });
          }

          // Serve OAuth 2.1 Protected Resource Metadata (RFC 9728)
          if (pathname === "/.well-known/oauth-protected-resource" ||
              pathname === "/.well-known/oauth-protected-resource/mcp") {
            return new Response(JSON.stringify({
              resource: `${ORIGIN}/mcp`,
              authorization_servers: [ORIGIN],
              bearer_methods_supported: ["header"],
              scopes_supported: ["mcp:read", "mcp:write"]
            }), { headers: { "Content-Type": "application/json" } });
          }

          // Handle /authorize - auto-approve for demo
          if (pathname === "/authorize") {
            if (req.method === "GET") {
              try {
                const options = {
                  authorizeEndpoint: "/authorize",
                  tokenEndpoint: "/oauth/token",
                  clientRegistrationEndpoint: "/oauth/register",
                  clientIdMetadataDocumentEnabled: true,
                  clientIdMetadataDocumentFallback: true,
                  apiRoute: "/mcp",
                  apiHandler: { fetch: async () => new Response() },
                  resourceMetadata: {
                    resource: "https://learn-mcp-step-06.sas4211.workers.dev/mcp",
                    authorization_servers: ["https://learn-mcp-step-06.sas4211.workers.dev"],
                    bearer_methods_supported: ["header"],
                    scopes_supported: ["mcp:read", "mcp:write"],
                  },
                  defaultHandler: { fetch: async () => new Response() },
                };
                const oauthApi = getOAuthApi(options, envBinding);
                await ensureUserExists(envBinding);
                const authRequest = await oauthApi.parseAuthRequest(req);
                const { redirectTo } = await oauthApi.completeAuthorization({
                  request: authRequest,
                  userId: "test-user",
                  metadata: { label: "Approved" },
                  scope: authRequest.scope,
                  props: {
                    userId: "test-user",
                    organizationId: "org_001",
                    role: "member"
                  }
                });

                return Response.redirect(redirectTo, 302);
              } catch (e: any) {
                return new Response(`Authorize error: ${e?.message || e}\nStack: ${e?.stack || 'none'}`, { status: 400 });
              }
            }
            return new Response("Method Not Allowed", { status: 405 });
          }

          return new Response("Not Found", { status: 404 });
        }
      },
    });

    return oauthProvider.fetch(request, env, ctx);
  }
};
