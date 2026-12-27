import { McpServer } from "@modelcontextprotocol/server";
import { OAuthProvider, getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, fromJsonSchema } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createAuthServer } from "./auth";

const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "orders_by_month",
  "average_order_value",
  "city_sales",
  "repeat_customers",
  "product_revenue",
  "monthly_customers",
] as const;

type EnvWithAuth = {
  AUTH_DB: unknown;
  NOTES?: unknown;
  NEON_DB_URL?: string;
  ORG_ID?: string;
};

function validateOAuthToken(authHeader: string): { valid: boolean; userId?: string; organizationId?: string; role?: string } | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null

  const token = authHeader.substring(7)
  // Simple token validation - in production use proper JWT validation
  if (!token || token.length <= 10) return null

  // Return validated user info
  return {
    valid: true,
    userId: 'validated',
    organizationId: 'personal',
    role: 'member'
  }
}

function getOrgId(extra: any, env: EnvWithAuth): string {
  return extra?.authInfo?.props?.organizationId || env.ORG_ID || "personal";
}

function jsonText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

async function getPool(env: EnvWithAuth) {
  if (!env.NEON_DB_URL) {
    throw new Error("NEON_DB_URL is not set. Run: cf workers secrets update NEON_DB_URL");
  }
  const { Pool } = require("@neondatabase/serverless");
  const pool = new Pool({ connectionString: env.NEON_DB_URL });
  pool.on("error", (err: Error) => {
    console.error("Unhandled pg client error (logged, not crashing):", err);
  });
  return pool;
}

const QUESTION_SQL: Record<string, string> = {
  monthly_revenue: `
    SELECT DATE_TRUNC('month', o.order_date) AS month,
           COALESCE(SUM(oi.unit_price * oi.quantity), 0) AS revenue,
           COUNT(DISTINCT o.order_id) AS order_count
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
    WHERE o.org_id = $1
    GROUP BY 1 ORDER BY 1`,
  top_products: `
    SELECT p.name AS product, p.current_price, SUM(oi.quantity) AS total_quantity,
           SUM(oi.unit_price * oi.quantity) AS total_revenue
    FROM order_items oi
    JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
    WHERE oi.org_id = $1
    GROUP BY p.name, p.current_price
    ORDER BY total_revenue DESC LIMIT 10`,
  best_customers: `
    SELECT c.name AS customer, c.city, COUNT(DISTINCT o.order_id) AS orders,
           SUM(oi.unit_price * oi.quantity) AS total_spend
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id AND c.org_id = o.org_id
    JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
    WHERE o.org_id = $1
    GROUP BY c.name, c.city
    ORDER BY total_spend DESC LIMIT 10`,
  revenue_by_category: `
    SELECT cat.name AS category, SUM(oi.unit_price * oi.quantity) AS revenue,
           SUM(oi.quantity) AS units
    FROM order_items oi
    JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
    LEFT JOIN categories cat ON cat.category_id = p.category_id AND cat.org_id = p.org_id
    WHERE oi.org_id = $1 GROUP BY cat.name ORDER BY revenue DESC`,
  orders_by_month: `
    SELECT DATE_TRUNC('month', order_date) AS month, COUNT(*) AS orders
    FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
  average_order_value: `
    SELECT COALESCE(AVG(order_total), 0) AS average_order_value
    FROM (SELECT o.order_id, SUM(oi.unit_price * oi.quantity) AS order_total
          FROM orders o JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
          WHERE o.org_id = $1 GROUP BY o.order_id) t`,
  city_sales: `
    SELECT c.city, COUNT(DISTINCT o.order_id) AS orders,
           SUM(oi.unit_price * oi.quantity) AS revenue
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id AND c.org_id = o.org_id
    JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
    WHERE o.org_id = $1 GROUP BY c.city ORDER BY revenue DESC`,
  repeat_customers: `
    SELECT COUNT(*) AS repeat_customers,
           COALESCE(SUM(order_count), 0) AS repeat_orders
    FROM (SELECT customer_id, COUNT(*) AS order_count
          FROM orders WHERE org_id = $1 GROUP BY customer_id HAVING COUNT(*) > 1) t`,
  product_revenue: `
    SELECT p.name AS product, SUM(oi.unit_price * oi.quantity) AS revenue
    FROM order_items oi
    JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
    WHERE oi.org_id = $1 GROUP BY p.name ORDER BY revenue DESC`,
  monthly_customers: `
    SELECT DATE_TRUNC('month', order_date) AS month,
           COUNT(DISTINCT customer_id) AS customers
    FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
};

const COMPARE_SQL: Record<string, { flat: string; normalized: string }> = {
  monthly_revenue: {
    flat: `SELECT DATE_TRUNC('month', order_date) AS month,
                  SUM(unit_price * quantity) AS revenue,
                  COUNT(DISTINCT order_id) AS order_count
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
    normalized: QUESTION_SQL.monthly_revenue,
  },
  top_products: {
    flat: `SELECT product_name AS product, SUM(quantity) AS total_quantity,
                  SUM(unit_price * quantity) AS total_revenue
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY product_name ORDER BY total_revenue DESC LIMIT 10`,
    normalized: QUESTION_SQL.top_products,
  },
  best_customers: {
    flat: `SELECT customer_name AS customer, customer_city AS city,
                  COUNT(DISTINCT order_id) AS orders,
                  SUM(unit_price * quantity) AS total_spend
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY customer_name, customer_city
           ORDER BY total_spend DESC LIMIT 10`,
    normalized: QUESTION_SQL.best_customers,
  },
};

function createServer(env: any) {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "2026-07-28",
  });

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
      const orgId = getOrgId(extra, env as EnvWithAuth);
      const pool = await getPool(env as EnvWithAuth);
      try {
        const cols = await pool.query(
          `SELECT table_name, column_name, data_type
           FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name IN ('customers','categories','products','orders','order_items')
           ORDER BY table_name, ordinal_position`
        );
        const fks = await pool.query(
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
      } finally {
        await pool.end();
      }
    }
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer business question",
      description: "Answer one fixed, parameterized sales question for the signed-in company. Questions: monthly_revenue, top_products, best_customers, revenue_by_category, orders_by_month, average_order_value, city_sales, repeat_customers, product_revenue, monthly_customers.",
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
      const orgId = getOrgId(extra, env as EnvWithAuth);
      const question = String(args.question);
      const sql = QUESTION_SQL[question];
      if (!sql) {
        return { content: [{ type: "text" as const, text: `Unknown business question: ${question}` }], isError: true };
      }
      const pool = await getPool(env as EnvWithAuth);
      try {
        const result = await pool.query(sql, [orgId]);
        return {
          content: [{ type: "text" as const, text: `Result for "${question}" (org ${orgId}):\n${jsonText(result.rows)}` }],
          structuredContent: { question, orgId, rows: result.rows, rowCount: result.rowCount ?? result.rows.length },
        };
      } finally {
        await pool.end();
      }
    }
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare designs",
      description: "Compare a fixed question on staging.flat_sales versus the normalized tables, and report flat-spreadsheet anomalies (especially customers with more than one city). Supported questions: monthly_revenue, top_products, best_customers.",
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
      const orgId = getOrgId(extra, env as EnvWithAuth);
      const question = String(args.question);
      const pair = COMPARE_SQL[question];
      const pool = await getPool(env as EnvWithAuth);
      try {
        const flat = await pool.query(pair.flat, [orgId]);
        const normalized = await pool.query(pair.normalized, [orgId]);
        const anomalyRows = await pool.query(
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
      } finally {
        await pool.end();
      }
    }
  );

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

const ISSUER = "https://learn-mcp-step-05.sas4211.workers.dev";

export default {
  async fetch(request: Request, env: any, ctx: any) {
    const mcpHandler = createMcpHandler(() => createServer(env));
    const oauthProvider = new OAuthProvider({
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      resourceMetadata: {
        resource: "https://learn-mcp-step-05.sas4211.workers.dev/mcp",
        authorization_servers: ["https://learn-mcp-step-05.sas4211.workers.dev"],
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

          if (pathname === "/.well-known/oauth-protected-resource" ||
              pathname === "/.well-known/oauth-protected-resource/mcp") {
            return new Response(JSON.stringify({
              resource: `${ORIGIN}/mcp`,
              authorization_servers: [ORIGIN],
              bearer_methods_supported: ["header"],
              scopes_supported: ["mcp:read", "mcp:write"]
            }), { headers: { "Content-Type": "application/json" } });
          }

          if (pathname === "/authorize") {
            if (req.method === "GET") {
              try {
                const options = {
                  authorizeEndpoint: "/authorize",
                  tokenEndpoint: "/oauth/token",
                  clientRegistrationEndpoint: "/oauth/register",
                  apiRoute: "/mcp",
                  apiHandler: { fetch: async () => new Response() },
                  resourceMetadata: {
                    resource: "https://learn-mcp-step-05.sas4211.workers.dev/mcp",
                    authorization_servers: ["https://learn-mcp-step-05.sas4211.workers.dev"],
                    bearer_methods_supported: ["header"],
                    scopes_supported: ["mcp:read", "mcp:write"],
                  },
                  defaultHandler: { fetch: async () => new Response() },
                };
                const oauthApi = getOAuthApi(options, envBinding);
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
