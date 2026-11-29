import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { AuthSetupError, type Auth, getAuth } from "./auth";
import {
  type AppEnv,
  type Database,
  DatabaseSetupError,
  type Row,
  databaseErrorText,
  getDatabase,
} from "./db";
import { type Identity, IdentityError, isAdmin, resolveIdentity } from "./identity";
import { consentPage, homePage, signInPage, welcomePage } from "./pages";
import {
  DEMO_ORG_ID,
  FLAT_STATS_SQL,
  NORMALIZED_STATS_SQL,
  QUESTIONS,
  QUESTION_NAMES,
  SCHEMA_COLUMNS_SQL,
  SCHEMA_KEYS_SQL,
  SEED_STATEMENTS,
  type QuestionName,
  questionQuery,
} from "./sales";

/**
 * Step 05: the sales assistant, now with a real business database.
 *
 * D1 keeps users, sessions, clients and companies (step 04). Business data lives
 * in Neon Postgres: a normalized schema with `customers`, `categories`,
 * `products`, `orders` and `order_items`, every row owned by a company.
 *
 * The tools below never accept SQL. They run queries written in sales.ts with
 * the caller's company bound as a parameter, so a clever prompt cannot read
 * another company's sales or change the schema.
 */

type ServerOptions = {
  auth: Auth;
  identity: Identity;
  db: Database;
};

const MAX_MEMBERS = 100;
const DEFAULT_LIMIT = 10;

const formatValue = (value: unknown): string => {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return String(value);
  return String(value);
};

/** A small markdown table, so the model can quote real numbers, not a summary. */
export function formatRows(rows: Row[]): string {
  if (rows.length === 0) return "No rows matched.";

  const columns = Object.keys(rows[0]!);
  const header = `| ${columns.join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map(
    (row) => `| ${columns.map((column) => formatValue(row[column])).join(" | ")} |`,
  );

  return [header, divider, ...body].join("\n");
}

export function createStockroomServer({ auth, identity, db }: ServerOptions): McpServer {
  const server = new McpServer({
    name: "stockroom-sales-assistant",
    version: "5.0.0",
  });

  // ---------------------------------------------------------------------------
  // Tools. Read-only, company-scoped, fixed SQL.
  // ---------------------------------------------------------------------------

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Return every table, column, type and key of Stockroom's sales database, plus a short explanation of the normal form each table is in. Use it first when the user asks how the data is organized, why the schema looks like this, or what they can ask about. It reads the live database, not a hard-coded list.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const columns = await db.query<Row>(SCHEMA_COLUMNS_SQL);
        const keys = await db.query<Row>(SCHEMA_KEYS_SQL);

        const byTable = new Map<string, string[]>();
        for (const column of columns) {
          const table = `${column.schema}.${column.table_name}`;
          const line = `  ${column.column_name} ${column.data_type}${column.not_null === true ? " not null" : ""}`;
          byTable.set(table, [...(byTable.get(table) ?? []), line]);
        }

        const tableLines = [...byTable].map(
          ([table, lines]) => `${table}\n${lines.join("\n")}`,
        );

        const keyLines = keys.map(
          (key) => `  ${key.table_name}: ${key.definition}`,
        );

        const explanation = [
          "public.customers, public.categories and public.products each describe one thing, keyed by (org_id, id): third normal form.",
          "public.orders records who bought when; it holds no customer details, only customer_id, so a customer's city is stored once.",
          "public.order_items is the order line, keyed by (org_id, order_id, line_no), and keeps unit_price as a copy on purpose: the price charged must not change when the catalogue price does.",
          "staging.flat_sales is the original spreadsheet, kept for comparison: it repeats the customer and product facts on every row and puts two products in one cell on several orders.",
        ].join("\n");

        return {
          content: [
            {
              type: "text",
              text: `Sales schema for ${identity.orgName}:\n\n${tableLines.join("\n\n")}\n\nKeys and checks:\n${keyLines.join("\n")}\n\nWhy it looks like this:\n${explanation}`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            tables: [...byTable].map(([table, lines]) => ({
              table,
              columns: lines.map((line) => line.trim()),
            })),
            keys: keys.map((key) => ({
              table: key.table_name,
              kind: key.kind,
              definition: key.definition,
            })),
            explanation,
          },
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: databaseErrorText(error) }],
        };
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten named sales questions for the signed-in user's company, from the normalized tables. Pick the question that matches what the user asked; if none fits, say so instead of guessing. Every answer is a fixed, reviewed query with this company as a parameter, so the numbers are exact and no SQL is generated.",
      inputSchema: z.object({
        question: z
          .enum(QUESTION_NAMES as [QuestionName, ...QuestionName[]])
          .describe(
            [
              "monthly_revenue: revenue per month (trend over time)",
              "top_products: best products by revenue and units",
              "top_customers: best customers by revenue and order count",
              "revenue_by_category: revenue per product category",
              "average_order_value: one average order value, with order count",
              "orders_by_city: orders, revenue and customers per city",
              "best_month: the single highest-revenue month",
              "repeat_customers: customers with more than one order",
              "slow_movers: catalogue products that were never sold",
              "revenue_by_quarter: revenue per calendar quarter",
            ].join("; "),
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe(
            `How many rows to return for the ranked questions (default ${DEFAULT_LIMIT}). Ignored by questions that return one row per month, quarter or city.`,
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question, limit }) => {
      const { text, params } = questionQuery(question, identity.orgId, limit ?? DEFAULT_LIMIT);

      try {
        const rows = await db.query<Row>(text, params);
        const table = formatRows(rows);

        return {
          content: [
            {
              type: "text",
              text: `${question.replaceAll("_", " ")} for ${identity.orgName}:\n\n${table}`,
            },
          ],
          structuredContent: {
            question,
            company: identity.orgName,
            rowCount: rows.length,
            rows,
            answer: QUESTIONS[question].description,
          },
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: databaseErrorText(error) }],
        };
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized design",
      description:
        "Measure the same year of sales twice: once from the flat spreadsheet (staging.flat_sales) and once from the normalized tables. Returns both sets of counts and revenue plus the anomalies the flat design causes: one customer stored with two cities, one product with two prices, and orders with two products in one cell. Use it when the user asks why normalization matters, or why the old spreadsheet gave a customer two addresses.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const [flat] = await db.query<Row>(FLAT_STATS_SQL, [identity.orgId]);
        const [normalized] = await db.query<Row>(NORMALIZED_STATS_SQL, [identity.orgId]);

        if (!flat || !normalized) {
          return {
            isError: true,
            content: [{ type: "text", text: "The database returned no rows for this company." }],
          };
        }

        const flatCustomerSpellings = Number(flat.customer_spellings ?? 0);
        const flatCustomerNames = Number(flat.customer_names ?? 0);
        const multiProductCells = Number(flat.multi_product_cells ?? 0);
        const mixedPrices = Number(flat.products_with_two_prices ?? 0);

        const anomalies = [
          `The spreadsheet stores ${flatCustomerNames} customers under ${flatCustomerSpellings} name-and-city spellings, so grouping by the spreadsheet splits one customer in two. The normalized tables have ${normalized.customers} rows and one city per customer.`,
          `${multiProductCells} order lines put two products in one cell, so the price and quantity on that row cannot say which product they belong to. Those are ${multiProductCells} rows the spreadsheet cannot split without a human.`,
          `${mixedPrices} product${mixedPrices === 1 ? " has" : "s have"} more than one price in the spreadsheet, because the catalogue price was copied onto each order line. The normalized tables keep one list price per product and the price charged on the order line.`,
          `Spreadsheet revenue: ${flat.revenue}. Normalized revenue: ${normalized.revenue}. They differ because a two-product cell was charged once, at one product's price.`,
        ].join("\n");

        return {
          content: [
            {
              type: "text",
              text: `Same sales, two designs (${identity.orgName}):\n\nFlat spreadsheet:\n${formatRows([flat])}\n\nNormalized tables:\n${formatRows([normalized])}\n\nWhat the flat design gets wrong:\n${anomalies}`,
            },
          ],
          structuredContent: { company: identity.orgName, flat, normalized, anomalies },
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: databaseErrorText(error) }],
        };
      }
    },
  );

  // The demo year is loaded under org_id 'demo' by the migrations. This copies
  // it into the caller's company, so a newly signed-in user has something real
  // to ask about. It is a write, so only an admin may run it.
  server.registerTool(
    "seed_my_company_data",
    {
      title: "Load the demo sales year into my company (admins only)",
      description:
        "Copy the demo year of sales (6 customers, 11 products, 26 orders, plus the flat spreadsheet it arrived as) into the signed-in user's company. Use it once, when the user's company has no sales yet and they want to try the business questions or compare_designs. Running it twice changes nothing. Only company admins may call it.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      if (!isAdmin(identity)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden: seed_my_company_data is for company admins, and you are ${identity.role === "member" ? "a member" : `a ${identity.role}`} of ${identity.orgName}. Ask an admin of your company to run it.`,
            },
          ],
        };
      }

      try {
        for (const statement of SEED_STATEMENTS) {
          await db.query(statement.text, [identity.orgId, DEMO_ORG_ID]);
        }

        const [normalized] = await db.query<Row>(NORMALIZED_STATS_SQL, [identity.orgId]);

        return {
          content: [
            {
              type: "text",
              text: `${identity.orgName} now has ${normalized?.customers} customers, ${normalized?.products} products, ${normalized?.orders} orders and ${normalized?.order_lines} order lines. Try answer_business_question with top_products, or compare_designs.`,
            },
          ],
          structuredContent: { company: identity.orgName, ...normalized },
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: databaseErrorText(error) }],
        };
      }
    },
  );

  // Kept from step 04: the role check in action.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in the signed-in user's company and their roles. Only company admins may call it; members get a permission error. Use it when an admin asks who else has access.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (!isAdmin(identity)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden: list_company_members is for company admins, and you are ${identity.role === "member" ? "a member" : `a ${identity.role}`} of ${identity.orgName}. Ask an admin of your company to run it.`,
            },
          ],
        };
      }

      const ctx = await auth.$context;
      const members = (await ctx.adapter.findMany({
        model: "member",
        where: [{ field: "organizationId", value: identity.orgId }],
        limit: MAX_MEMBERS,
      })) as { userId: string; role: string }[];

      const rows = await Promise.all(
        members.map(async (member) => {
          const user = (await ctx.adapter.findOne({
            model: "user",
            where: [{ field: "id", value: member.userId }],
          })) as { name: string; email: string } | null;

          return {
            name: user?.name ?? "(removed user)",
            email: user?.email ?? "",
            role: member.role,
          };
        }),
      );

      return {
        content: [
          {
            type: "text",
            text: `${identity.orgName} has ${rows.length} member${rows.length === 1 ? "" : "s"}: ${rows
              .map((row) => `${row.name} (${row.role})`)
              .join(", ")}.`,
          },
        ],
        structuredContent: { company: identity.orgName, members: rows },
      };
    },
  );

  return server;
}

const jsonRpcError = (status: number, message: string): Response =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status, headers: { "cache-control": "no-store" } },
  );

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    let auth: Auth;
    try {
      auth = getAuth(env as AppEnv, url.origin);
    } catch (error) {
      if (error instanceof AuthSetupError) return jsonRpcError(500, error.message);
      throw error;
    }

    // The MCP endpoint: a valid token is required before anything else runs.
    if (url.pathname === "/mcp") {
      const baseURL = (env.BETTER_AUTH_URL ?? url.origin).replace(/\/$/, "");

      return requireMcpAuth(
        auth,
        async (mcpRequest: Request, claims: Record<string, unknown>) => {
          let identity: Identity;
          try {
            identity = await resolveIdentity(auth, claims);
          } catch (error) {
            if (error instanceof IdentityError) return jsonRpcError(403, error.message);
            throw error;
          }

          let db: Database;
          try {
            db = getDatabase(env as AppEnv);
          } catch (error) {
            if (error instanceof DatabaseSetupError) {
              return jsonRpcError(500, error.message);
            }
            throw error;
          }

          // Built per request, because the tools act for this caller. The
          // server is stateless, so nothing is lost by not sharing one.
          const handler = createMcpHandler(() => createStockroomServer({ auth, identity, db }));

          return handler(mcpRequest, env, ctx);
        },
        { resource: `${baseURL}/mcp` },
      )(request);
    }

    // Everything Better Auth serves: sign-in, the OAuth endpoints, the JWKS and
    // the discovery documents MCP clients read.
    if (url.pathname.startsWith("/api/auth") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    if (url.pathname === "/sign-in") return signInPage(auth, request);
    if (url.pathname === "/consent") return consentPage(auth, request);
    if (url.pathname === "/welcome") return welcomePage(auth, request);
    if (url.pathname === "/") return homePage();

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
