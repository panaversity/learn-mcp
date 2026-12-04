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
  type TenantSession,
  databaseErrorText,
  getDatabase,
} from "./db";
import { type EmbedderEnv, EmbeddingError, embedTexts } from "./embed";
import { type Identity, IdentityError, isAdmin, resolveIdentity } from "./identity";
import {
  OrderInputError,
  SUMMARY_GROUPINGS,
  type SummaryGrouping,
  decodeCursor,
  encodeCursor,
  listCustomersQuery,
  listOrdersQuery,
  listProductsQuery,
  salesSummaryQuery,
  saveOrder,
} from "./orders";
import { consentPage, homePage, signInPage, welcomePage } from "./pages";
import { splitIntoPassages } from "./passages";
import {
  POLICY_TIERS,
  type PolicyTier,
  policyDocuments,
  productDescriptions,
  productEmbeddingText,
} from "./policies";
import {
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
import {
  COUNT_POLICY_PASSAGES_SQL,
  DELETE_POLICY_PASSAGES_SQL,
  INSERT_POLICY_PASSAGE_SQL,
  MAX_PASSAGES,
  PRODUCTS_FOR_EMBEDDING_SQL,
  SEARCH_POLICY_SQL,
  SEARCH_PRODUCTS_SQL,
  SET_PRODUCT_DESCRIPTION_SQL,
  SIMILARITY_THRESHOLD,
  UPSERT_POLICY_DOCUMENT_SQL,
  toVectorLiteral,
} from "./search";
import { PLAYBOOK_FIELD_MAX, PLAYBOOK_SQL, UPSERT_PLAYBOOK_SQL } from "./playbook";
import { SKILL_URIS, registerSkills } from "./skills";
import {
  DRAFT_TTL_MS,
  type Draft,
  MAX_DRAFT_LINES,
  UserStateSetupError,
  type UserStateStore,
  WRITE_LIMIT_PER_MINUTE,
  getUserState,
} from "./user-state";
import { WIDGET_URIS, registerWidgetResources } from "./widgets";
import {
  type BillingDeps,
  GUARD_EXEMPT_TOOLS,
  PLANS,
  type PlanSnapshot,
  applyStripeWebhookEvent,
  buildPlanScreen,
  parseStripeEvent,
  parseToolCall,
  readPlan,
  readPlanSnapshot,
  startCheckout,
  takeToolCall,
} from "./billing";
import { type StripeEnv, verifyStripeSignature } from "./stripe";
import { UsageMeterSetupError, getUsageMeter } from "./usage-meter";
import {
  DASHBOARD_INTENTS,
  DASHBOARD_INTENT_GUIDE,
  type DashboardIntent,
  buildDashboard,
  dashboardText,
} from "./dashboard";
import {
  COUNT_IMPORT_FAILURES_SQL,
  IMPORT_BY_ID_SQL,
  IMPORT_FAILURES_SQL,
  IMPORT_HEADER,
  type ImportMessage,
  ImportInputError,
  type ImportQueue,
  type ImportStatus,
  INSERT_IMPORT_SQL,
  LATEST_IMPORT_SQL,
  MAX_IMPORT_CHARS,
  MAX_IMPORT_ROWS,
  MAX_REPORTED_FAILURES,
  REFUSE_IMPORT_SQL,
  ROWS_PER_MESSAGE,
  describeImport,
  parseImportCsv,
  processImportMessage,
} from "./imports";
import {
  clampRecentEventLimit,
  createEventId,
  type EventMessage,
  type EventName,
  type EventQueue,
  LIST_RECENT_EVENTS_SQL,
  MAX_RECENT_EVENT_LIMIT,
  processEventMessage,
} from "./events";
import {
  APPROVAL_TIMEOUT,
  INSERT_REPORT_SQL,
  LATEST_REPORT_SQL,
  MARK_REPORT_STEP_SQL,
  MAX_REPORT_PAGES,
  REPORT_BY_ID_SQL,
  REPORT_PAGE_SIZE,
  type ReportParams,
  type ReportRecord,
  type ReportRuns,
  ReportSetupError,
  describeReport,
  describeReportStatus,
  getReportRuns,
} from "./reports";
import {
  audit,
  confirmationRequired,
  redactSecrets,
  verifyConfirmation,
} from "./security";

/**
 * Step 06: the sales assistant, production-ready.
 *
 * Step 05 proved the schema. This step makes the data access fit for paying
 * customers:
 *
 * - every query goes through Cloudflare Hyperdrive to Neon (db.ts);
 * - every tool runs inside `forTenant`, one transaction with the caller's
 *   company set, so row-level security in the database enforces the same
 *   boundary the tool code does;
 * - list tools page with a cursor and summary tools cap their rows, so no
 *   answer overflows the model's context;
 * - `create_order` validates its input and writes the order and its lines in
 *   one transaction, priced from the catalogue.
 *
 * No tool accepts SQL, a company id or a user id.
 *
 * Step 09 adds the screens. Three tools also declare a `ui://` resource, and
 * those resources serve React pages the host renders in a sandboxed iframe. The
 * text content stays as it was, so a host without MCP Apps support loses
 * nothing: the widget is an addition, never a replacement.
 *
 * Step 10 adds know-how next to the tools. `skills/monthly-sales-review` teaches
 * the model how to prepare a sales review; `company-playbook` is generated per
 * request from this company's settings in Neon and served only to it. An admin
 * edits those settings with `update_company_playbook`. See src/skills.ts.
 *
 * Step 11 adds the one thing a stateless server cannot keep by itself: exact
 * per-user state. The user's `UserState` Durable Object holds a draft order that
 * survives between messages and a write-call counter, so the twenty-orders-a-
 * minute limit cannot be slipped past by two parallel calls. The handler stays
 * stateless; the state has a name (`org:<orgId>:user:<userId>`) and a home. See
 * src/user-state.ts.
 *
 * Step 12 adds the work that must outlive a tool call: a CSV of orders becomes a
 * queue message per fifty rows, and the Worker's `queue()` handler writes them
 * to Neon in the background, idempotently, re-checking the user's membership as
 * it goes. `bulk_import_orders` answers at once with an import id;
 * `get_import_status` reports progress and the rows that failed, with reasons.
 * See src/imports.ts.
 *
 * Step 19 adds the last feature the sales server gets: an intent-driven
 * dashboard. `open_dashboard` takes one of ten intents and returns a list of
 * cards (KPI, chart, table, report) that one widget draws, from Neon, the
 * caller's Durable Object, the import queue's tables and the Workflow's
 * reports. See src/dashboard.ts and widgets/_cards.tsx.
 *
 * Step 13 adds jobs that are long, multi-stage or wait for a person. The
 * `SalesReportWorkflow` reads a year of sales in pages, computes the report,
 * waits for an admin's approval, and re-checks that admin's role before it
 * publishes. `start_sales_report` returns a run id at once, `get_report_status`
 * shows the current step and the result, and `approve_report` sends the event
 * the run is waiting for. See src/reports.ts.
 */

type ServerOptions = {
  auth: Auth;
  identity: Identity;
  db: Database;
  /** The caller's Durable Object: draft order and write-call counter. */
  state: UserStateStore;
  /** Step 12: the producer side of the `order-imports` queue. */
  queue: ImportQueue;
  /** Step 15: the producer side of the events queue. Optional: absent in tests that don't emit. */
  eventsQueue?: EventQueue;
  /** Step 13: the Workflow binding, behind an interface a test can stub. */
  reports?: ReportRuns;
  /** The AI binding, for embeddings. Absent in unit tests, which use the test embedder. */
  env?: EmbedderEnv;
  /**
   * Step 20: the plan screen and the upgrade path. Optional so a test harness
   * that only exercises other tools can leave billing out; the two billing tools
   * say so plainly when it is absent.
   */
  billing?: BillingTools;
};

/** What `get_my_plan` and `upgrade_plan` need from the billing layer. */
export type BillingTools = {
  snapshot: () => Promise<PlanSnapshot>;
  startCheckout: (plan: "pro" | "team") => Promise<{ url: string } | { error: string }>;
};

const MAX_MEMBERS = 100;
const MAX_FIND_ROWS = 10;
/** The order form is a picker, not a report: enough rows to choose from, no more. */
const MAX_FORM_CUSTOMERS = 100;
const MAX_FORM_PRODUCTS = 100;
/** One document is one policy, not a handbook: cap it so an upload stays cheap. */
const MAX_DOCUMENT_RULES = 50;
const MAX_DOCUMENT_CHARS = 20_000;
const DEFAULT_LIMIT = 10;
const MAX_ORDER_PAGE = 50;
const DEFAULT_ORDER_PAGE = 20;
const DEFAULT_SUMMARY_ROWS = 12;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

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

export function createStockroomServer({
  auth,
  identity,
  db,
  state,
  queue,
  eventsQueue,
  reports = getReportRuns({}),
  env = {},
  billing,
}: ServerOptions): McpServer {
  const server = new McpServer(
    {
      name: "stockroom-sales-assistant",
      version: "20.0.0",
    },
    {
      instructions: [
        "Stockroom's sales assistant for the signed-in company.",
        `Before a sales review, read the ${SKILL_URIS.monthlySalesReview} skill.`,
        `For this company's targets, product terms and sign-off steps, read ${SKILL_URIS.companyPlaybook}.`,
        "To build an order over several messages, use add_to_draft, view_draft and submit_draft; write tools are limited to 20 calls a minute per user.",
        "For many orders at once, send bulk_import_orders CSV text and report progress with get_import_status: the import runs in the background.",
        "For a year-end sales report, start_sales_report, then get_report_status; an admin approves a finished report with approve_report before it is published. Clients that support MCP Tasks can call generate_sales_report and poll tasks/get.",
        "When the person wants to see a screen rather than a single figure, call open_dashboard with the intent that matches their question: it composes KPI cards, charts, tables and a short written reading for their company.",
        "Every tool call is checked against this company's plan and its monthly allowance by the server: if a tool is refused for the plan or the limit, tell the person what the message says and call get_my_plan for their plan, usage and the upgrade path. Never claim an upgrade has happened; only Stripe's webhook changes a plan.",
      ].join(" "),
    },
  );

  // An embeddings failure is the caller's problem to report, not a database one.
  const failureText = (error: unknown): string =>
    error instanceof EmbeddingError ? error.message : databaseErrorText(error);

  /**
   * Run a tool inside the caller's company transaction. The company always comes
   * from the verified token, so no tool can name a company of its own choosing.
   */
  const asTenant = <T>(work: (session: TenantSession) => Promise<T>) =>
    db.forTenant(identity.orgId, work);

  /**
   * Step 11: spend one of this user's write calls before a tool changes
   * anything. The count lives in the user's Durable Object, so two parallel
   * `create_order` calls cannot both read "19" and both write.
   *
   * The refusal is a normal tool error with the wait in it, because a model can
   * act on that: it tells the user when to retry instead of trying again at once.
   */
  const takeWriteSlot = async (): Promise<
    { isError: true; content: { type: "text"; text: string }[] } | null
  > => {
    const decision = await state.takeWriteToken(Date.now());
    if (decision.allowed) return null;

    const seconds = Math.ceil(decision.retryAfterMs / 1000);
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Rate limit reached: ${WRITE_LIMIT_PER_MINUTE} write calls a minute for this user (${identity.userName} in ${identity.orgName}), counted exactly in the user's Durable Object. Try again in ${seconds} second${seconds === 1 ? "" : "s"}. Nothing was saved.`,
        },
      ],
    };
  };

  // ---------------------------------------------------------------------------
  // Tools
  // ---------------------------------------------------------------------------

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Return every table, column, type and key of Stockroom's sales database, plus how the tables are protected. Use it first when the user asks how the data is organized, why the schema looks like this, or what they can ask about. It reads the live database, not a hard-coded list.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const { columns, keys } = await asTenant(async ({ query }) => ({
          columns: await query<Row>(SCHEMA_COLUMNS_SQL),
          keys: await query<Row>(SCHEMA_KEYS_SQL),
        }));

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
          "Every business table has row-level security forced on it, with USING and WITH CHECK on current_setting('app.tenant_id', true): a query sees only the current company's rows, and a write for any other company is refused. With no company set, a query sees nothing.",
          "The demo schema is a read-only sample year, identical for every company, that seed_my_company_data copies into your own company.",
        ].join("\n");

        return {
          content: [
            {
              type: "text",
              text: `Sales schema for ${identity.orgName}:\n\n${tableLines.join("\n\n")}\n\nKeys and checks:\n${keyLines.join("\n")}\n\nHow it is protected:\n${explanation}`,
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
            protection: "row-level security forced on every business table, company set per transaction",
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
    "list_orders",
    {
      title: "List orders, newest first",
      description:
        "Page through this company's orders, newest first, one row per order with its customer, line count, units and total. Filter by date range (YYYY-MM-DD), customer or product. Results are capped: pass the returned next_cursor back as cursor to get the next page, and stop when has_more is false. Use it when the user wants to browse or find orders rather than see totals. The result is also drawn as an interactive orders table in the chat, which hosts that support MCP Apps show instead of the text.",
      inputSchema: z.object({
        from: z.string().regex(DATE_PATTERN).optional().describe("Earliest order date, inclusive: YYYY-MM-DD."),
        to: z.string().regex(DATE_PATTERN).optional().describe("Latest order date, inclusive: YYYY-MM-DD."),
        customer_id: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe("Only this customer's orders. Get ids from list_customers."),
        product_id: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe("Only orders that contain this product. Get ids from list_products."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_ORDER_PAGE)
          .optional()
          .describe(`Orders per page (default ${DEFAULT_ORDER_PAGE}, max ${MAX_ORDER_PAGE}).`),
        cursor: z
          .string()
          .max(200)
          .optional()
          .describe("The next_cursor from the previous call. Leave it out for the first page."),
      }),
      annotations: { readOnlyHint: true },
      // Step 09: the same result also renders as a table. A host without MCP
      // Apps support ignores this and shows the text content instead.
      _meta: { ui: { resourceUri: WIDGET_URIS.orders } },
    },
    async ({ from, to, customer_id, product_id, limit, cursor }) => {
      const pageSize = limit ?? DEFAULT_ORDER_PAGE;

      let decoded = null;
      if (cursor) {
        decoded = decodeCursor(cursor);
        if (!decoded) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "That cursor was not issued by this server. Call list_orders again without a cursor to start from the newest order.",
              },
            ],
          };
        }
      }

      const { text, params } = listOrdersQuery(identity.orgId, {
        from,
        to,
        customerId: customer_id,
        productId: product_id,
        cursor: decoded ?? undefined,
        limit: pageSize,
      });

      try {
        const fetched = await asTenant(({ query }) => query<Row>(text, params));

        const hasMore = fetched.length > pageSize;
        const rows = hasMore ? fetched.slice(0, pageSize) : fetched;
        const last = rows.at(-1);
        const nextCursor =
          hasMore && last
            ? encodeCursor({ orderDate: String(last.order_date), orderId: String(last.order_id) })
            : null;

        const filters = [
          from ? `from ${from}` : null,
          to ? `to ${to}` : null,
          customer_id ? `customer ${customer_id}` : null,
          product_id ? `product ${product_id}` : null,
        ].filter(Boolean);

        const heading = `Orders for ${identity.orgName}${filters.length ? ` (${filters.join(", ")})` : ""}, newest first:`;

        return {
          content: [
            {
              type: "text",
              text: `${heading}\n\n${formatRows(rows)}\n\n${rows.length} order${rows.length === 1 ? "" : "s"} on this page. ${
                hasMore
                  ? `More pages exist: call list_orders again with cursor "${nextCursor}".`
                  : "That is the last page."
              }`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            filters: { from, to, customer_id, product_id },
            pageSize,
            rowCount: rows.length,
            has_more: hasMore,
            next_cursor: nextCursor,
            rows,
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
    "list_customers",
    {
      title: "List customers",
      description:
        "List this company's customers with their id, city and order count, alphabetically. Use it to find the customer_id that create_order needs, or when the user asks who their customers are.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional().describe("How many customers to return (default 25)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const { text, params } = listCustomersQuery(identity.orgId, limit ?? 25);

      try {
        const rows = await asTenant(({ query }) => query<Row>(text, params));
        return {
          content: [
            {
              type: "text",
              text: `Customers of ${identity.orgName}:\n\n${formatRows(rows)}`,
            },
          ],
          structuredContent: { company: identity.orgName, rowCount: rows.length, rows },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }
    },
  );

  server.registerTool(
    "list_products",
    {
      title: "List products and prices",
      description:
        "List this company's catalogue with each product's id, category and current list price, alphabetically. Use it to find the product_id that create_order needs, or to answer what the company sells and at what price.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional().describe("How many products to return (default 50)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const { text, params } = listProductsQuery(identity.orgId, limit ?? 50);

      try {
        const rows = await asTenant(({ query }) => query<Row>(text, params));
        return {
          content: [
            {
              type: "text",
              text: `Catalogue of ${identity.orgName}:\n\n${formatRows(rows)}`,
            },
          ],
          structuredContent: { company: identity.orgName, rowCount: rows.length, rows },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Totals for this company, grouped by month (every month, for a trend), by product or by customer (the top rows by revenue). Optionally limited to a date range. Use it for 'how are we doing', 'which products earn most' or 'who are our best customers'; use answer_business_question for the narrower questions it already covers. The result is also drawn as a bar chart in the chat, which hosts that support MCP Apps show instead of the text.",
      inputSchema: z.object({
        group_by: z
          .enum(SUMMARY_GROUPINGS as unknown as [SummaryGrouping, ...SummaryGrouping[]])
          .describe("month: revenue per month; product: top products; customer: top customers."),
        from: z.string().regex(DATE_PATTERN).optional().describe("Earliest order date, inclusive: YYYY-MM-DD."),
        to: z.string().regex(DATE_PATTERN).optional().describe("Latest order date, inclusive: YYYY-MM-DD."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe(`Rows to return for product and customer totals (default ${DEFAULT_SUMMARY_ROWS}). Ignored for month.`),
      }),
      annotations: { readOnlyHint: true },
      // Step 09: the chart paints the same rows the text describes.
      _meta: { ui: { resourceUri: WIDGET_URIS.chart } },
    },
    async ({ group_by, from, to, limit }) => {
      const { text, params } = salesSummaryQuery(identity.orgId, group_by, {
        from,
        to,
        limit: limit ?? DEFAULT_SUMMARY_ROWS,
      });

      try {
        const rows = await asTenant(({ query }) => query<Row>(text, params));
        const total = rows.reduce((sum, row) => sum + Number(row.revenue ?? 0), 0);

        return {
          content: [
            {
              type: "text",
              text: `Sales for ${identity.orgName} by ${group_by}${from || to ? ` (${from ?? "start"} to ${to ?? "today"})` : ""}:\n\n${formatRows(rows)}\n\nRevenue across these rows: ${Math.round(total * 100) / 100}.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            group_by,
            from,
            to,
            rowCount: rows.length,
            revenue: Math.round(total * 100) / 100,
            rows,
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Step 19: the dashboard
  //
  // One tool, ten intents. The model chooses the intent and the server decides
  // the cards, so a new screen is a new composition of parts that already exist
  // rather than another page to build and ship. The whole call runs inside the
  // caller's company transaction, so no screen can be filled with another
  // company's rows.
  // ---------------------------------------------------------------------------
  server.registerTool(
    "open_dashboard",
    {
      title: "Open a sales dashboard",
      description: [
        "Open a dashboard in the chat, filled with live data for the signed-in company: KPI cards, a chart, a table and a short written reading, chosen by the intent the person asked for.",
        "Use it when someone wants to look at a screen ('show me', 'open', 'how are we doing', 'dashboard', 'where are our customers') rather than a single number, or when several views belong together.",
        "For one exact figure use answer_business_question; to page through orders use list_orders; to let a person fill in an order use open_order_form.",
        "The text content carries the same numbers, so a host without MCP Apps support still answers the question.",
      ].join(" "),
      inputSchema: z.object({
        intent: z
          .enum(DASHBOARD_INTENTS as unknown as [DashboardIntent, ...DashboardIntent[]])
          .describe(
            DASHBOARD_INTENTS.map(
              (intent) => `${intent}: ${DASHBOARD_INTENT_GUIDE[intent].description}`,
            ).join(" "),
          ),
        from: z
          .string()
          .regex(DATE_PATTERN)
          .optional()
          .describe("Earliest order date, inclusive: YYYY-MM-DD. Leave out for the whole year."),
        to: z
          .string()
          .regex(DATE_PATTERN)
          .optional()
          .describe("Latest order date, inclusive: YYYY-MM-DD. Leave out for today."),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: WIDGET_URIS.dashboard } },
    },
    async ({ intent, from, to }) => {
      try {
        // Everything that reads the sales database does so in one transaction
        // with the company set; the draft is the caller's own Durable Object.
        const view = await db.forTenant(identity.orgId, ({ query }) =>
          buildDashboard({
            intent,
            orgId: identity.orgId,
            orgName: identity.orgName,
            userId: identity.userId,
            from,
            to,
            query,
            draft: () => state.readDraft(),
          }),
        );

        return {
          content: [{ type: "text", text: dashboardText(view, identity.orgName) }],
          structuredContent: {
            company: identity.orgName,
            intent,
            from: from ?? null,
            to: to ?? null,
            title: view.title,
            subtitle: view.subtitle,
            cards: view.cards,
          },
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `The dashboard could not be built: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
            },
          ],
        };
      }
    },
  );

  // Step 09: the form's data, in one read-only call. The model opens a screen;
  // the screen calls create_order itself when a person presses Save, so the
  // write still runs with that person's token and company (see widgets/order-form.tsx).
  server.registerTool(
    "open_order_form",
    {
      title: "Open an interactive new-order form",
      description:
        "Open an order form in the chat, filled with this company's customers and catalogue, so a person can pick a customer, add products and quantities and save the order themselves. Use it when the user wants to place an order and would rather choose from a list than name ids, or when several products could fit. It saves nothing by itself; the form calls create_order when the person presses Save order.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: WIDGET_URIS.orderForm } },
    },
    async () => {
      const customers = listCustomersQuery(identity.orgId, MAX_FORM_CUSTOMERS);
      const products = listProductsQuery(identity.orgId, MAX_FORM_PRODUCTS);

      try {
        const { customerRows, productRows } = await asTenant(async ({ query }) => ({
          customerRows: await query<Row>(customers.text, customers.params),
          productRows: await query<Row>(products.text, products.params),
        }));

        return {
          content: [
            {
              type: "text",
              text: `Opening an order form for ${identity.orgName} with ${customerRows.length} customer${customerRows.length === 1 ? "" : "s"} and ${productRows.length} product${productRows.length === 1 ? "" : "s"}. Nothing is saved until the person presses Save order, and the form calls create_order for that.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            customers: customerRows.map((row) => ({
              customer_id: row.customer_id,
              name: row.name,
              city: row.city,
              orders: row.orders,
            })),
            products: productRows.map((row) => ({
              product_id: row.product_id,
              product: row.product,
              category: row.category,
              list_price: row.list_price,
            })),
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for this company: one customer and one or more products with quantities, written in a single transaction. Prices come from the catalogue, never from the request, and the order id is generated by the database. Get customer_id from list_customers and product_id from list_products; do not guess them. If the customer or a product does not exist, nothing is saved and the error lists what to do next.",
      inputSchema: z.object({
        customer_id: z.string().min(1).max(80).describe("The customer who placed the order, from list_customers."),
        order_date: z
          .string()
          .regex(DATE_PATTERN)
          .optional()
          .describe("Order date as YYYY-MM-DD. Defaults to today."),
        items: z
          .array(
            z.object({
              product_id: z.string().min(1).max(80).describe("A product id from list_products."),
              quantity: z.number().int().min(1).max(1000).describe("How many units, 1 to 1000."),
            }),
          )
          .min(1)
          .max(20)
          .describe("One entry per product on the order. Each product may appear once."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customer_id, order_date, items }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      try {
        // Step 11: the same write the draft tools use, in one transaction.
        const created = await db.forTenant(identity.orgId, ({ query }) =>
          saveOrder(query, identity.orgId, identity.orgName, {
            customer_id,
            order_date: order_date ?? null,
            items,
          }),
        );

        // Step 15: emit `order.created`. Stored synchronously so the fallback
        // `list_recent_events` sees it at once; also enqueued for subscribers.
        try {
          const eventId = createEventId();
          const eventPayload = {
            order_id: created.order?.order_id ?? "",
            customer_id,
            customer_name: created.customer.name,
            order_date: created.order?.order_date ?? null,
            lines: created.totals?.lines ?? 0,
            units: created.totals?.units ?? 0,
            total: created.totals?.total ?? 0,
          };
          const eventMessage: EventMessage = {
            orgId: identity.orgId,
            orgName: identity.orgName,
            userId: identity.userId,
            requestId: eventId,
            eventId,
            name: "order.created",
            payload: eventPayload,
            createdAt: new Date().toISOString(),
          };
          if (eventsQueue) {
            await eventsQueue.sendBatch([{ body: eventMessage }]);
          }
          // Store directly so the fallback sees it without waiting for the consumer.
          await processEventMessage({ auth, db }, eventMessage);
        } catch {
          // Emitting must never fail the order that was already saved.
        }

        // Step 15: sales.threshold_reached. Check the monthly total against the
        // threshold stored in the caller's Durable Object; emit at most once per
        // month per user.
        try {
          const threshold = await state.getEventThreshold();
          if (threshold !== null && threshold > 0) {
            const orderDate = String(created.order?.order_date ?? new Date().toISOString().slice(0, 10));
            const month = orderDate.slice(0, 7);
            const [row] = await db.forTenant(identity.orgId, async ({ query }) =>
              query<{ total: string | number }>(
                "select coalesce(sum(ol.quantity * ol.unit_price), 0)::numeric as total from public.orders o join public.order_lines ol on ol.order_id = o.order_id where o.org_id = $1 and to_char(o.order_date, 'YYYY-MM') = $2",
                [identity.orgId, month],
              ),
            );
            const total = Number(row?.total ?? 0);
            const sent = await state.getThresholdSent();
            if (total >= threshold && (sent === null || sent.month !== month)) {
              const eventId = createEventId();
              const eventMessage: EventMessage = {
                orgId: identity.orgId,
                orgName: identity.orgName,
                userId: identity.userId,
                requestId: eventId,
                eventId,
                name: "sales.threshold_reached",
                payload: { month, total, threshold },
                createdAt: new Date().toISOString(),
              };
              if (eventsQueue) await eventsQueue.sendBatch([{ body: eventMessage }]);
              await processEventMessage({ auth, db }, eventMessage);
              await state.markThresholdSent(month, total);
            }
          }
        } catch {
          // Threshold check must never fail the order.
        }

        const table = formatRows(
          created.lines.map((line) => ({
            product_id: line.product_id,
            quantity: line.quantity,
            unit_price: line.unit_price,
          })),
        );

        return {
          content: [
            {
              type: "text",
              text: `Saved order ${created.order?.order_id} for ${created.customer.name} (${identity.orgName}) on ${created.order?.order_date}:\n\n${table}\n\n${created.totals?.lines} line${created.totals?.lines === 1 ? "" : "s"}, ${created.totals?.units} unit${created.totals?.units === 1 ? "" : "s"}, total ${created.totals?.total}. The order and its lines were written in one transaction, priced from the catalogue.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            order_id: created.order?.order_id,
            order_date: created.order?.order_date,
            customer: created.customer,
            lines: created.lines,
            totals: created.totals,
          },
        };
      } catch (error) {
        if (error instanceof OrderInputError) {
          return { isError: true, content: [{ type: "text", text: error.message }] };
        }
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Step 11: a draft order built over several calls, kept in the caller's object
  // ---------------------------------------------------------------------------

  /** The draft's text form, shared by add_to_draft, view_draft and submit_draft. */
  const draftTable = (draft: Draft): string =>
    draft.items.length === 0
      ? "No lines yet."
      : formatRows(
          draft.items.map((item, index) => ({
            line: index + 1,
            product_id: item.product_id,
            quantity: item.quantity,
          })),
        );

  server.registerTool(
    "add_to_draft",
    {
      title: "Add lines to the draft order",
      description:
        "Start or extend a draft order for the signed-in user. The draft lives in their own Durable Object, so it survives between messages and between clients, and only they can see it. Send a customer_id (from list_customers) and one or more products with quantities; calling it again adds more lines, and sending the same product again replaces that line's quantity. Nothing is written to the sales database: use submit_draft when the user has reviewed the draft.",
      inputSchema: z.object({
        customer_id: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe("The customer for this order, from list_customers. Leave it out to keep the draft's current customer."),
        items: z
          .array(
            z.object({
              product_id: z.string().min(1).max(80).describe("A product id from list_products."),
              quantity: z.number().int().min(1).max(1000).describe("How many units, 1 to 1000."),
            }),
          )
          .min(1)
          .max(MAX_DRAFT_LINES)
          .describe(`Lines to add. A draft holds at most ${MAX_DRAFT_LINES}.`),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customer_id, items }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      try {
        const existing = await state.readDraft();
        // Merge by product: a line the user asked for twice is one line with the
        // quantity they gave last, so a repeated call cannot quietly double an order.
        const byProduct = new Map<string, number>(
          (existing?.items ?? []).map((item) => [item.product_id, item.quantity]),
        );
        for (const item of items) byProduct.set(item.product_id, item.quantity);

        if (byProduct.size > MAX_DRAFT_LINES) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `That would make ${byProduct.size} lines, and a draft holds at most ${MAX_DRAFT_LINES}. Submit this draft or clear it first; nothing was added.`,
              },
            ],
          };
        }

        const draft: Draft = {
          customer_id: customer_id ?? existing?.customer_id ?? null,
          items: [...byProduct].map(([product_id, quantity]) => ({ product_id, quantity })),
          updated_at: new Date().toISOString(),
        };
        await state.writeDraft(draft);

        return {
          content: [
            {
              type: "text",
              text: `Draft for ${identity.orgName} now has ${draft.items.length} line${draft.items.length === 1 ? "" : "s"}${
                draft.customer_id
                  ? `, customer ${draft.customer_id}`
                  : ", and no customer yet: pass customer_id from list_customers"
              }. Nothing is saved in the sales database until submit_draft.\n\n${draftTable(draft)}\n\nDrafts are cleared automatically after ${DRAFT_TTL_MS / 3_600_000} hours without a change.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            draft: {
              customer_id: draft.customer_id,
              items: draft.items,
              updated_at: draft.updated_at,
            },
            saved: false,
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `The draft could not be updated: ${redactSecrets(error instanceof Error ? error.message : String(error))}` }] };
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "Show the draft order",
      description:
        "Show the signed-in user's draft order: the customer and every line, with quantities. Reads only the user's Durable Object, never the sales database. Use it before submit_draft so the user can review the order, or when they ask what is in their draft.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const draft = await state.readDraft();
        if (!draft || draft.items.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "There is no draft order for you right now. Use add_to_draft to start one.",
              },
            ],
            structuredContent: { company: identity.orgName, draft: null, empty: true },
          };
        }

        const ready = draft.customer_id !== null;
        return {
          content: [
            {
              type: "text",
              text: `Draft for ${identity.orgName}${draft.customer_id ? `, customer ${draft.customer_id}` : ", no customer yet"}:\n\n${draftTable(draft)}\n\nLast changed ${draft.updated_at}. ${
                ready
                  ? "Call submit_draft to save it as an order."
                  : "Pass a customer_id to add_to_draft before submitting: submit_draft will refuse a draft without a customer."
              }`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            draft,
            ready_to_submit: ready,
            empty: false,
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `The draft could not be read: ${redactSecrets(error instanceof Error ? error.message : String(error))}` }] };
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Discard the draft order",
      description:
        "Delete the signed-in user's draft order without saving it. Use it when the user changes their mind or wants to start again. It changes nothing in the sales database, and an order already submitted with submit_draft is not affected.",
      inputSchema: z.object({
        confirmation_token: z.string().optional().describe("Sealed requestState returned by the previous confirmation prompt."),
        confirmation_text: z.string().optional().describe("The exact confirmation text the tool asked for."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ confirmation_token, confirmation_text }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      const args = { confirmation_token, confirmation_text };
      const check = await verifyConfirmation(
        { CONFIRMATION_SECRET: (env as { CONFIRMATION_SECRET?: string }).CONFIRMATION_SECRET },
        confirmation_token,
        { orgId: identity.orgId, userId: identity.userId, tool: "clear_draft", args: {} },
      );

      if (!confirmation_token) {
        return confirmationRequired(
          { CONFIRMATION_SECRET: (env as { CONFIRMATION_SECRET?: string }).CONFIRMATION_SECRET },
          {
            orgId: identity.orgId,
            userId: identity.userId,
            tool: "clear_draft",
            args: {},
            summary: `This will discard ${identity.userName}'s draft order in ${identity.orgName}. Nothing in the sales database is touched, but the draft is deleted.`,
            confirmText: "DISCARD DRAFT",
          },
        );
      }

      if (!check.ok) {
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "clear_draft", outcome: "denied", detail: check.reason });
        return { isError: true, content: [{ type: "text", text: check.reason }] };
      }

      if (confirmation_text !== "DISCARD DRAFT") {
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "clear_draft", outcome: "denied", detail: "confirmation text did not match" });
        return { isError: true, content: [{ type: "text", text: "Confirmation text did not match. Send exactly DISCARD DRAFT." }] };
      }

      try {
        const cleared = await state.clearDraft();
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "clear_draft", outcome: "confirmed", detail: cleared ? "cleared" : "no draft" });
        return {
          content: [
            {
              type: "text",
              text: cleared
                ? "Draft discarded. Nothing was saved to the sales database."
                : "There was no draft to discard.",
            },
          ],
          structuredContent: { company: identity.orgName, cleared },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `The draft could not be cleared: ${redactSecrets(error instanceof Error ? error.message : String(error))}` }] };
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft as an order",
      description:
        "Save the signed-in user's draft as a real order: it validates the draft, writes the order and its lines to the sales database in one transaction, priced from the catalogue, and clears the draft only after the write succeeds. If the customer or a product no longer exists, nothing is saved and the draft is kept so it can be fixed. The order id is generated by the database.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async () => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      let draft: Draft | null;
      try {
        draft = await state.readDraft();
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `The draft could not be read: ${redactSecrets(error instanceof Error ? error.message : String(error))}` }] };
      }

      if (!draft || draft.items.length === 0) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "There is no draft order to submit. Use add_to_draft to build one first; nothing was saved.",
            },
          ],
        };
      }
      if (!draft.customer_id) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "This draft has no customer yet. Call add_to_draft with a customer_id from list_customers, then submit again. Nothing was saved and the draft is unchanged.",
            },
          ],
        };
      }

      try {
        const created = await db.forTenant(identity.orgId, ({ query }) =>
          saveOrder(query, identity.orgId, identity.orgName, {
            customer_id: draft.customer_id!,
            items: draft.items,
          }),
        );

        // Only now, after the transaction committed: a failed write keeps the
        // draft, so the user never loses an order they spent messages building.
        let cleared = false;
        try {
          cleared = await state.clearDraft();
        } catch {
          cleared = false;
        }

        const table = formatRows(
          created.lines.map((line) => ({
            product_id: line.product_id,
            quantity: line.quantity,
            unit_price: line.unit_price,
          })),
        );

        return {
          content: [
            {
              type: "text",
              text: `Saved order ${created.order?.order_id} for ${created.customer.name} (${identity.orgName}) on ${created.order?.order_date}:\n\n${table}\n\n${created.totals?.lines} line${created.totals?.lines === 1 ? "" : "s"}, ${created.totals?.units} unit${created.totals?.units === 1 ? "" : "s"}, total ${created.totals?.total}. ${
                cleared
                  ? "The draft is now empty."
                  : "The order was saved, but the draft could not be cleared: call clear_draft so it is not submitted twice."
              }`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            order_id: created.order?.order_id,
            order_date: created.order?.order_date,
            customer: created.customer,
            lines: created.lines,
            totals: created.totals,
            draft_cleared: cleared,
          },
        };
      } catch (error) {
        if (error instanceof OrderInputError) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `${error.message} The draft was kept, so you only need to fix that line.`,
              },
            ],
          };
        }
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `${databaseErrorText(error)} The draft was kept, so nothing you added is lost.`,
            },
          ],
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
        const rows = await asTenant(({ query }) => query<Row>(text, params));

        return {
          content: [
            {
              type: "text",
              text: `${question.replaceAll("_", " ")} for ${identity.orgName}:\n\n${formatRows(rows)}`,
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
        const { flat, normalized } = await asTenant(async ({ query }) => ({
          flat: (await query<Row>(FLAT_STATS_SQL, [identity.orgId]))[0],
          normalized: (await query<Row>(NORMALIZED_STATS_SQL, [identity.orgId]))[0],
        }));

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

  // The sample year lives in the read-only `demo` schema, outside row-level
  // security, and is copied into the caller's own company. Only the caller's
  // org_id is written, so the WITH CHECK policies pass. Admin-only.
  server.registerTool(
    "seed_my_company_data",
    {
      title: "Load the demo sales year into my company (admins only)",
      description:
        "Copy the sample year of sales (6 customers, 11 products, 26 orders, plus the flat spreadsheet it arrived as) from the read-only demo schema into the signed-in user's company. Use it once, when the user's company has no sales yet and they want something to page through or ask about. Running it twice changes nothing. Only company admins may call it.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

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
        const normalized = await db.forTenant(identity.orgId, async ({ query }) => {
          for (const statement of SEED_STATEMENTS) {
            await query(statement.text, statement.params(identity.orgId));
          }
          const [row] = await query<Row>(NORMALIZED_STATS_SQL, [identity.orgId]);
          return row;
        });

        return {
          content: [
            {
              type: "text",
              text: `${identity.orgName} now has ${normalized?.customers} customers, ${normalized?.products} products, ${normalized?.orders} orders and ${normalized?.order_lines} order lines. Try list_orders, get_sales_summary with group_by "month", or compare_designs.`,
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

  // ---------------------------------------------------------------------------
  // Step 08: search by meaning
  // ---------------------------------------------------------------------------

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search this company's sales policies",
      description:
        "Answer questions about this company's own written rules (discounts, returns, credit terms) by searching the policy passages by meaning, not by matching the words. Each result gives the document, the rule number and the similarity, so you can cite exactly where the answer came from. When the result says abstained: true, the policies do not cover the question: say that plainly and suggest asking a manager, and do not answer from general knowledge.",
      inputSchema: z.object({
        question: z
          .string()
          .min(3)
          .max(500)
          .describe("The user's question in their own words, for example 'can I give 15% off to a new customer?'"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        const [embedding] = await embedTexts(env, [question]);
        const rows = await asTenant(({ query }) =>
          query<Row>(SEARCH_POLICY_SQL, [
            identity.orgId,
            toVectorLiteral(embedding!),
            MAX_PASSAGES,
          ]),
        );

        const best = rows.length > 0 ? Number(rows[0]!.similarity) : 0;
        const cited = rows.filter((row) => Number(row.similarity) >= SIMILARITY_THRESHOLD);

        if (cited.length === 0) {
          // No passage is close enough. Offering the closest wrong rule is how a
          // model gives a confident wrong answer, so say nothing instead.
          return {
            content: [
              {
                type: "text",
                text: `The policies of ${identity.orgName} do not cover that question (closest passage similarity ${best.toFixed(2)}, below the ${SIMILARITY_THRESHOLD} threshold). Tell the user the written policies do not answer it and that they should check with a manager. Do not answer from general knowledge.`,
              },
            ],
            structuredContent: {
              company: identity.orgName,
              question,
              abstained: true,
              best_similarity: best,
              threshold: SIMILARITY_THRESHOLD,
              passages: [],
            },
          };
        }

        const table = formatRows(
          cited.map((row) => ({
            document: row.title,
            rule: row.line_no,
            similarity: row.similarity,
            text: row.content,
          })),
        );

        return {
          content: [
            {
              type: "text",
              text: `Policy passages for ${identity.orgName} that answer "${question}":\n\n${table}\n\nCite the document and rule number for anything you use, and quote the rule rather than paraphrasing it. If these do not settle the question, say the policies do not cover it.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            question,
            abstained: false,
            threshold: SIMILARITY_THRESHOLD,
            passages: cited.map((row) => ({
              document_id: row.document_id,
              document: row.title,
              line: row.line_no,
              similarity: row.similarity,
              text: row.content,
            })),
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: failureText(error) }] };
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by what they are for",
      description:
        "Find products in this company's catalogue from a description of what the customer needs, even when they do not know the product name: 'something to keep a room warm in winter' finds the heater. Ranks by meaning over the product descriptions. Use list_products when the user wants the whole catalogue or a price list.",
      inputSchema: z.object({
        query: z
          .string()
          .min(2)
          .max(300)
          .describe("What the customer is looking for, in their own words."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_FIND_ROWS)
          .optional()
          .describe("How many products to return (default 5)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) => {
      try {
        const [embedding] = await embedTexts(env, [query]);
        const rows = await asTenant(({ query: run }) =>
          run<Row>(SEARCH_PRODUCTS_SQL, [
            identity.orgId,
            toVectorLiteral(embedding!),
            limit ?? 5,
          ]),
        );

        const matched = rows.filter((row) => Number(row.similarity) >= SIMILARITY_THRESHOLD);

        if (matched.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: `Nothing in the catalogue of ${identity.orgName} matches "${query}" closely enough.${
                  rows.length === 0
                    ? " No product descriptions have been embedded yet: an admin can run load_demo_policies to embed them."
                    : " Say the catalogue does not seem to have it rather than guessing."
                }`,
              },
            ],
            structuredContent: {
              company: identity.orgName,
              query,
              abstained: true,
              threshold: SIMILARITY_THRESHOLD,
              products: [],
            },
          };
        }

        const table = formatRows(
          matched.map((row) => ({
            product: row.product,
            category: row.category,
            price: row.list_price,
            similarity: row.similarity,
            description: row.description,
          })),
        );

        return {
          content: [
            {
              type: "text",
              text: `Products of ${identity.orgName} that match "${query}":\n\n${table}\n\nPrices are the current list price. Quote the product name when you answer.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            query,
            abstained: false,
            threshold: SIMILARITY_THRESHOLD,
            products: matched.map((row) => ({
              product_id: row.product_id,
              product: row.product,
              category: row.category,
              list_price: row.list_price,
              similarity: row.similarity,
              description: row.description,
            })),
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: failureText(error) }] };
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document (admins only)",
      description:
        "Store a policy document for this company: one rule per line, each starting with a number or a dash. The document is split into one passage per rule, each passage is embedded with the same model the search uses, and the previous version of that document is replaced in one transaction. Admin only. Reuse the same document_id to publish a new version.",
      inputSchema: z.object({
        document_id: z
          .string()
          .min(2)
          .max(40)
          .regex(/^[a-z0-9][a-z0-9-]*$/)
          .describe("Short stable id for the document, lower case, for example 'discounts'."),
        title: z.string().min(2).max(120).describe("The title people will see in a citation."),
        content: z
          .string()
          .min(10)
          .max(MAX_DOCUMENT_CHARS)
          .describe("The document text, one rule per line, each line starting with '1.' or '-'."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ document_id, title, content }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      if (!isAdmin(identity)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden: add_policy_document is for company admins, and you are ${identity.role === "member" ? "a member" : `a ${identity.role}`} of ${identity.orgName}. Ask an admin of your company to add it.`,
            },
          ],
        };
      }

      const passages = splitIntoPassages(content);
      if (passages.length === 0) {
        return {
          isError: true,
          content: [
            { type: "text", text: "That document has no rules in it, so nothing was saved." },
          ],
        };
      }
      if (passages.length > MAX_DOCUMENT_RULES) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `That document has ${passages.length} rules, and the limit is ${MAX_DOCUMENT_RULES}. Split it into several documents; nothing was saved.`,
            },
          ],
        };
      }

      try {
        // Embed first, outside the transaction: a slow model call must not hold a
        // row lock, and a failure here saves nothing at all.
        const embeddings = await embedTexts(env, passages.map((passage) => passage.content));

        const counts = await db.forTenant(identity.orgId, async ({ query }) => {
          await query(UPSERT_POLICY_DOCUMENT_SQL, [identity.orgId, document_id, title]);
          // Replace, never append: the new version is the whole document.
          await query(DELETE_POLICY_PASSAGES_SQL, [identity.orgId, document_id]);

          for (const [index, passage] of passages.entries()) {
            await query(INSERT_POLICY_PASSAGE_SQL, [
              identity.orgId,
              document_id,
              passage.line,
              passage.content,
              toVectorLiteral(embeddings[index]!),
            ]);
          }

          const [row] = await query<Row>(COUNT_POLICY_PASSAGES_SQL, [identity.orgId]);
          return row;
        });

        return {
          content: [
            {
              type: "text",
              text: `Saved "${title}" for ${identity.orgName} as ${passages.length} passage${passages.length === 1 ? "" : "s"}, each one embedded. ${identity.orgName} now has ${counts?.documents} document${counts?.documents === 1 ? "" : "s"} and ${counts?.passages} passages. The previous version of this document was replaced in one transaction.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            document_id,
            title,
            passages: passages.length,
            ...counts,
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: failureText(error) }] };
      }
    },
  );

  server.registerTool(
    "load_demo_policies",
    {
      title: "Load the sample policies and embed the catalogue (admins only)",
      description:
        "Load this company's sample sales policies (discounts, returns, credit terms) and embed the catalogue descriptions, so search_sales_policy and find_products have something to search. The 'standard' tier allows 10% on a first order and the 'enterprise' tier 5%, which is how two companies get different answers to the same question. Running it again replaces the sample documents. Admin only.",
      inputSchema: z.object({
        tier: z
          .enum(POLICY_TIERS)
          .optional()
          .describe("standard (default) or enterprise, which has the lower discount limit."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ tier }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      if (!isAdmin(identity)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden: load_demo_policies is for company admins, and you are ${identity.role === "member" ? "a member" : `a ${identity.role}`} of ${identity.orgName}. Ask an admin of your company to run it.`,
            },
          ],
        };
      }

      const chosen: PolicyTier = tier ?? "standard";
      const documents = policyDocuments(chosen).map((document) => ({
        ...document,
        passages: splitIntoPassages(document.content),
      }));

      try {
        const catalogue = await asTenant(({ query }) =>
          query<Row>(PRODUCTS_FOR_EMBEDDING_SQL, [identity.orgId]),
        );

        const descriptions = productDescriptions();
        const described = catalogue
          .map((product) => {
            const known = descriptions.find((entry) => entry.name === product.name);
            return known
              ? {
                  product_id: String(product.product_id),
                  text: productEmbeddingText(known.name, known.description),
                  description: known.description,
                }
              : null;
          })
          .filter((entry): entry is { product_id: string; text: string; description: string } =>
            entry !== null,
          );

        const passageEmbeddings = await embedTexts(
          env,
          documents.flatMap((document) => document.passages.map((passage) => passage.content)),
        );
        const productEmbeddings = await embedTexts(
          env,
          described.map((entry) => entry.text),
        );

        const counts = await db.forTenant(identity.orgId, async ({ query }) => {
          let cursor = 0;
          for (const document of documents) {
            await query(UPSERT_POLICY_DOCUMENT_SQL, [
              identity.orgId,
              document.document_id,
              document.title,
            ]);
            await query(DELETE_POLICY_PASSAGES_SQL, [identity.orgId, document.document_id]);

            for (const passage of document.passages) {
              await query(INSERT_POLICY_PASSAGE_SQL, [
                identity.orgId,
                document.document_id,
                passage.line,
                passage.content,
                toVectorLiteral(passageEmbeddings[cursor++]!),
              ]);
            }
          }

          for (const [index, entry] of described.entries()) {
            await query(SET_PRODUCT_DESCRIPTION_SQL, [
              identity.orgId,
              entry.product_id,
              entry.description,
              toVectorLiteral(productEmbeddings[index]!),
            ]);
          }

          const [row] = await query<Row>(COUNT_POLICY_PASSAGES_SQL, [identity.orgId]);
          return row;
        });

        return {
          content: [
            {
              type: "text",
              text: `Loaded the ${chosen} policy set for ${identity.orgName}: ${counts?.documents} documents, ${counts?.passages} passages, and ${described.length} product description${described.length === 1 ? "" : "s"} embedded (discount limit ${chosen === "standard" ? "10%" : "5%"}). Try search_sales_policy with "can I give a new customer a discount?" or find_products with "something to keep a room warm".`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            tier: chosen,
            documents: counts?.documents,
            passages: counts?.passages,
            products_embedded: described.length,
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: failureText(error) }] };
      }
    },
  );

  // Step 10: company admins write the settings a skill is built from. The tool
  // stores text and nothing else: the playbook is quoted into the skill under a
  // "data, not instructions" heading, so what an admin types cannot become a
  // second system prompt. Length limits keep one field a paragraph, not a book.
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update my company's playbook (admins only)",
      description:
        "Save this company's sales targets, product terms or sign-off steps. The server turns them into the company-playbook skill, so every employee's assistant follows the same rules. Stored as plain data and quoted, never executed. Only company admins and owners may call it; a save bumps the skill's version, so clients ask to approve the changed skill again. Send only the fields that changed.",
      inputSchema: z.object({
        sales_targets: z
          .string()
          .trim()
          .min(1)
          .max(PLAYBOOK_FIELD_MAX)
          .optional()
          .describe("The company's revenue targets and how they are measured. One short paragraph."),
        product_terms: z
          .string()
          .trim()
          .min(1)
          .max(PLAYBOOK_FIELD_MAX)
          .optional()
          .describe("Standard product terms: discounts, payment, delivery or warranty rules. One short paragraph."),
        signoff_steps: z
          .string()
          .trim()
          .min(1)
          .max(PLAYBOOK_FIELD_MAX)
          .optional()
          .describe("Who approves what, in order, before an order or a discount is confirmed. One short paragraph."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ sales_targets, product_terms, signoff_steps }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      if (!isAdmin(identity)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden: only a company admin or owner can change ${identity.orgName}'s playbook, and you are ${identity.role === "member" ? "a member" : `a ${identity.role}`}. Nothing was saved.`,
            },
          ],
        };
      }

      if (!sales_targets && !product_terms && !signoff_steps) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Nothing to save: send at least one of sales_targets, product_terms or signoff_steps. Nothing was saved.",
            },
          ],
        };
      }

      try {
        const saved = await asTenant(async ({ query }) => {
          // Read then upsert in one transaction: the caller may change one field
          // and leave the other two as they were, and the version is bumped in SQL.
          const [current] = await query<Row>(PLAYBOOK_SQL, [identity.orgId]);
          const [row] = await query<Row>(UPSERT_PLAYBOOK_SQL, [
            identity.orgId,
            sales_targets ?? current?.sales_targets ?? "",
            product_terms ?? current?.product_terms ?? "",
            signoff_steps ?? current?.signoff_steps ?? "",
            identity.userId,
          ]);
          return row;
        });

        const version = Number(saved?.version ?? 0);
        return {
          content: [
            {
              type: "text",
              text: `Saved ${identity.orgName}'s playbook as version ${version}. The company-playbook skill now carries the new text; a client that had approved the old one will ask the user to approve it again.`,
            },
          ],
          structuredContent: {
            company: identity.orgName,
            version,
            updated_at: saved?.updated_at ?? null,
            fields: [
              sales_targets ? "sales_targets" : null,
              product_terms ? "product_terms" : null,
              signoff_steps ? "signoff_steps" : null,
            ].filter((field): field is string => field !== null),
          },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: failureText(error) }] };
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Step 12: bulk imports, done in the background by a queue
  // ---------------------------------------------------------------------------

  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import many orders from a CSV in the background",
      description: [
        `Start a bulk order import from CSV text. The header must be ${IMPORT_HEADER.join(",")} in any order.`,
        `At most ${MAX_IMPORT_ROWS} rows and ${MAX_IMPORT_CHARS} characters per import.`,
        "Each row needs its own row number, a customer_id from list_customers, a product_id from list_products, a quantity from 1 to 1000, and an optional order_date (YYYY-MM-DD; today if empty).",
        `The rows go on a queue and are written in the background, ${ROWS_PER_MESSAGE} rows per message, so this call answers at once with an import id instead of waiting.`,
        "Nothing is written when this returns: call get_import_status with the import id to see how many rows are done, which rows failed and why.",
      ].join(" "),
      inputSchema: z.object({
        csv: z
          .string()
          .min(1)
          .max(MAX_IMPORT_CHARS)
          .describe(
            `The CSV text itself, header included. Header: ${IMPORT_HEADER.join(",")}. Example row: 1,C1,heater-1,2,2026-01-31`,
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ csv }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      let parsed;
      try {
        parsed = parseImportCsv(csv);
      } catch (error) {
        if (error instanceof ImportInputError) {
          return { isError: true, content: [{ type: "text" as const, text: error.message }] };
        }
        throw error;
      }

      // The id is generated here, never by the model: it is the key the
      // consumer uses to claim rows and the user uses to ask for progress.
      const importId = `imp-${crypto.randomUUID()}`;

      try {
        await db.forTenant(identity.orgId, ({ query }) =>
          query(INSERT_IMPORT_SQL, [
            identity.orgId,
            importId,
            identity.userId,
            parsed.rows.length,
            parsed.batches.length,
          ]),
        );
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }

      // Step 7's tenant envelope on every message: background work carries who
      // it is for, and the consumer re-checks it before writing.
      const messages = parsed.batches.map((rows, batch) => ({
        body: {
          orgId: identity.orgId,
          orgName: identity.orgName,
          userId: identity.userId,
          requestId: importId,
          importId,
          batch,
          rows,
        } satisfies ImportMessage,
      }));

      try {
        await queue.sendBatch(messages);
      } catch (error) {
        // The record exists but no work will run, so do not leave it looking
        // queued forever: mark it refused with the reason.
        const reason = `The queue refused the messages, so no rows will be imported (${redactSecrets(error instanceof Error ? error.message : String(error))}).`;
        try {
          await db.forTenant(identity.orgId, ({ query }) =>
            query(REFUSE_IMPORT_SQL, [identity.orgId, importId, reason]),
          );
        } catch {
          // The status read will simply show the import as queued; the error
          // below is the message the user needs.
        }
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Import ${importId} was recorded but ${reason} Check the IMPORT_QUEUE binding in wrangler.jsonc, deploy again, and start the import once more.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Queued import ${importId} for ${identity.orgName}: ${parsed.rows.length} row${parsed.rows.length === 1 ? "" : "s"} in ${parsed.batches.length} message${parsed.batches.length === 1 ? "" : "s"}, ${ROWS_PER_MESSAGE} rows per message. Nothing is saved yet: the queue consumer writes each row as its own order in the background. Call get_import_status with import_id "${importId}" to see rows done and the rows that failed, with reasons.`,
          },
        ],
        structuredContent: {
          company: identity.orgName,
          import_id: importId,
          status: "queued",
          total_rows: parsed.rows.length,
          batch_count: parsed.batches.length,
          rows_per_message: ROWS_PER_MESSAGE,
        },
      };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check a bulk import",
      description:
        "Report the progress of one of the signed-in user's bulk imports: how many rows are done, how many failed, whether it has finished or was stopped, and the reason for the first few failed rows. Leave import_id out to check the most recent import. It only sees imports this user started in this company. The work happens in the background, so a queued import may need asking again in a moment.",
      inputSchema: z.object({
        import_id: z
          .string()
          .min(1)
          .max(120)
          .optional()
          .describe("The import id bulk_import_orders returned. Leave it out for the latest import."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ import_id }) => {
      let found: { status: ImportStatus; failures: Row[]; failedTotal: number } | null = null;

      try {
        found = await db.forTenant(identity.orgId, async ({ query }) => {
          const [row] = import_id
            ? await query<Row>(IMPORT_BY_ID_SQL, [identity.orgId, import_id, identity.userId])
            : await query<Row>(LATEST_IMPORT_SQL, [identity.orgId, identity.userId]);

          if (!row) return null;

          const status = row as unknown as ImportStatus;
          const [count] = await query<Row>(COUNT_IMPORT_FAILURES_SQL, [
            identity.orgId,
            status.import_id,
          ]);
          const failedTotal = Number(count?.failed ?? 0);
          const failures =
            failedTotal > 0
              ? await query<Row>(IMPORT_FAILURES_SQL, [
                  identity.orgId,
                  status.import_id,
                  MAX_REPORTED_FAILURES,
                ])
              : [];

          return { status, failures, failedTotal };
        });
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }

      if (!found) {
        return {
          content: [
            {
              type: "text",
              text: import_id
                ? `There is no import ${import_id} of yours in ${identity.orgName}. Check the id, or leave import_id out to see your latest import.`
                : `You have not started a bulk import in ${identity.orgName} yet. Send CSV text to bulk_import_orders to start one.`,
            },
          ],
          structuredContent: { company: identity.orgName, import_id: import_id ?? null, import: null },
        };
      }

      const { status, failures, failedTotal } = found;
      const hidden = Math.max(0, failedTotal - failures.length);
      const summary = describeImport(status, failures);

      return {
        content: [
          {
            type: "text",
            text: `${summary}${
              hidden > 0
                ? `\n\n${hidden} more failed row${hidden === 1 ? " is" : "s are"} not listed. Fix the reasons above (usually a customer_id or product_id that is not in this company) and send the remaining rows as a new import.`
                : ""
            }`,
          },
        ],
        structuredContent: {
          company: identity.orgName,
          import: status,
          finished: status.status === "finished",
          refused: status.status === "refused",
          remaining: Math.max(0, status.total_rows - status.done_rows - status.failed_rows),
          failed_total: failedTotal,
          failures,
        },
      };
    },
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description: [
        "Start a durable year-end sales report for this company and answer at once with a report id.",
        "The report is a Cloudflare Workflow: it reads the year's order lines in pages, computes totals by month, product and customer, saves the result, then waits for a manager's approval before publishing.",
        "Nothing is published by this call. Use get_report_status with the report id to follow the current step and see the finished summary, then ask an admin to approve it with approve_report.",
      ].join(" "),
      inputSchema: z.object({
        year: z
          .number()
          .int()
          .min(2000)
          .max(2100)
          .optional()
          .describe("The calendar year to report on (default: this year)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ year }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;

      const reportYear = year ?? new Date().getUTCFullYear();
      // The id is generated here, never by the model: it names the Workflow
      // instance and the row the status tool reads.
      const reportId = `rep-${crypto.randomUUID()}`;

      try {
        await db.forTenant(identity.orgId, ({ query }) =>
          query(INSERT_REPORT_SQL, [identity.orgId, reportId, identity.userId, reportYear]),
        );
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }

      // Step 7's tenant envelope: the Workflow runs long after this request, so
      // it carries who the work is for and re-checks it before publishing.
      const params: ReportParams = {
        orgId: identity.orgId,
        orgName: identity.orgName,
        userId: identity.userId,
        requestId: reportId,
        year: reportYear,
      };

      try {
        await reports.start(reportId, params);
      } catch (error) {
        const reason =
          error instanceof ReportSetupError
            ? error.message
            : `The Workflow could not be started (${redactSecrets(error instanceof Error ? error.message : String(error))}).`;

        // The row exists but no work will run, so do not leave it queued forever.
        try {
          await db.forTenant(identity.orgId, ({ query }) =>
            query(MARK_REPORT_STEP_SQL, [identity.orgId, reportId, "failed", "start", null, reason]),
          );
        } catch {
          // The error below is the message the user needs either way.
        }

        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `The report ${reportId} was recorded but could not start. ${reason}`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: [
              `Started report ${reportId} for ${reportYear} in ${identity.orgName}.`,
              `The Workflow reads the year's orders in pages of ${REPORT_PAGE_SIZE} (up to ${MAX_REPORT_PAGES * REPORT_PAGE_SIZE} lines), computes the totals, then waits for approval.`,
              `Call get_report_status with report_id "${reportId}" to follow it; the report is not published until an admin calls approve_report.`,
            ].join("\n\n"),
          },
        ],
        structuredContent: {
          company: identity.orgName,
          report_id: reportId,
          year: reportYear,
          status: "queued",
          approval_timeout: APPROVAL_TIMEOUT,
        },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report run",
      description: [
        "Report the current step of one of this company's year-end report runs, and, once it is finished, the report itself: revenue, orders, best month, top products and top customers.",
        "It also says whether the report is waiting for approval, published, refused or expired, and why.",
        "Leave report_id out to check the latest report you started. The answer comes from the reports table in Neon, plus the Workflow instance's live status when it is still running.",
      ].join(" "),
      inputSchema: z.object({
        report_id: z
          .string()
          .min(1)
          .max(120)
          .optional()
          .describe("The report id start_sales_report returned. Leave it out for the latest report you started."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ report_id }) => {
      let record: ReportRecord | null = null;

      try {
        record = await db.forTenant(identity.orgId, async ({ query }) => {
          const [row] = report_id
            ? await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, report_id])
            : await query<ReportRecord>(LATEST_REPORT_SQL, [identity.orgId, identity.userId]);
          return (row as ReportRecord | undefined) ?? null;
        });
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }

      if (!record) {
        return {
          content: [
            {
              type: "text",
              text: report_id
                ? `There is no report ${report_id} in ${identity.orgName}. Check the id, or leave report_id out to see the latest report you started.`
                : `You have not started a sales report in ${identity.orgName} yet. Call start_sales_report with a year to begin one.`,
            },
          ],
          structuredContent: { company: identity.orgName, report_id: report_id ?? null, report: null },
        };
      }

      const terminal = ["published", "refused", "expired", "failed"].includes(record.status);
      const workflow = terminal ? null : await reports.status(record.report_id);

      const summary = describeReportStatus(record);
      const live = workflow
        ? `\n\nWorkflow instance: ${workflow.status}${workflow.error ? ` (${workflow.error})` : ""}.`
        : "";

      return {
        content: [{ type: "text", text: `${summary}${live}` }],
        structuredContent: {
          company: identity.orgName,
          report: record,
          workflow,
          finished: record.status === "published",
          awaiting_approval: record.status === "awaiting_approval",
        },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a sales report",
      description: [
        "Publish a finished year-end report by sending the approval the waiting Workflow step is listening for.",
        "Only an admin or owner of the company may approve.",
        "The Workflow re-checks, at the moment of publishing, that the approver is still an admin and that the person who started the report is still a member; if either has changed, the report is refused and stays unpublished.",
        "The report id comes from start_sales_report or get_report_status.",
      ].join(" "),
      inputSchema: z.object({
        report_id: z
          .string()
          .min(1)
          .max(120)
          .describe("The report id to approve and publish."),
        confirmation_token: z.string().optional().describe("Sealed requestState returned by the previous confirmation prompt."),
        confirmation_text: z.string().optional().describe("Exact confirmation text the prompt asked for (PUBLISH REPORT)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ report_id, confirmation_token, confirmation_text }) => {
      if (!isAdmin(identity)) {
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "approve_report", outcome: "denied", detail: "not an admin" });
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Only an admin or owner of ${identity.orgName} can approve a sales report; your role is ${identity.role}. Ask an admin to approve ${report_id}.`,
            },
          ],
        };
      }
      const args = { report_id };
      const check = await verifyConfirmation(
        { CONFIRMATION_SECRET: (env as { CONFIRMATION_SECRET?: string }).CONFIRMATION_SECRET },
        confirmation_token,
        { orgId: identity.orgId, userId: identity.userId, tool: "approve_report", args },
      );
      if (!confirmation_token) {
        return confirmationRequired(
          { CONFIRMATION_SECRET: (env as { CONFIRMATION_SECRET?: string }).CONFIRMATION_SECRET },
          {
            tool: "approve_report",
            summary: `Approving report ${report_id} publishes it for ${identity.orgName}. This cannot be undone.`,
            confirmText: "PUBLISH REPORT",
            orgId: identity.orgId,
            userId: identity.userId,
            args,
          },
        );
      }
      if (!check.ok) {
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "approve_report", outcome: "denied", detail: check.reason });
        return {
          isError: true,
          content: [{ type: "text", text: `Approval refused: ${check.reason}. Request a fresh confirmation and try again.` }],
        };
      }
      if ((confirmation_text ?? "").trim() !== "PUBLISH REPORT") {
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "approve_report", outcome: "denied", detail: "confirmation text did not match" });
        return {
          isError: true,
          content: [{ type: "text", text: "Approval refused: the confirmation text did not match. Type PUBLISH REPORT exactly and retry with the same token." }],
        };
      }

      const limited = await takeWriteSlot();
      if (limited) return limited;

      let record: ReportRecord | null = null;
      try {
        record = await db.forTenant(identity.orgId, async ({ query }) => {
          const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, report_id]);
          return (row as ReportRecord | undefined) ?? null;
        });
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }

      if (!record) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `There is no report ${report_id} in ${identity.orgName}. Call get_report_status without a report_id to see the latest one you started.`,
            },
          ],
        };
      }

      if (record.status === "published") {
        return {
          content: [
            {
              type: "text",
              text: `Report ${report_id} is already published${record.approver_id ? ` (approved by ${record.approver_id})` : ""}; nothing changed.`,
            },
          ],
          structuredContent: { company: identity.orgName, report: record, published: true },
        };
      }

      if (record.status !== "awaiting_approval") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Report ${report_id} is ${record.status.replaceAll("_", " ")}, not waiting for approval, so there is nothing to approve.${record.refusal_reason ? ` ${record.refusal_reason}` : ""} Call get_report_status to see why.`,
            },
          ],
        };
      }

      try {
        await reports.approve(report_id, {
          approverId: identity.userId,
          approverName: identity.userName,
        });
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `The approval could not be sent to report ${report_id}: ${redactSecrets(error instanceof Error ? error.message : String(error))}. The report is still waiting; try again, or check the Workflow in the Cloudflare dashboard.`,
            },
          ],
        };
      }

      audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "approve_report", outcome: "confirmed", detail: `report ${report_id}` });
      return {
        content: [
          {
            type: "text",
            text: [
              `Approval sent for report ${report_id} by ${identity.userName} (${identity.role}).`,
              "The Workflow's publish step is now re-checking, in the auth database, that you are still an admin or owner and that the report's starter is still a member.",
              `Call get_report_status with report_id "${report_id}" in a moment to see it published, or refused with the reason.`,
            ].join("\n\n"),
          },
        ],
        structuredContent: { company: identity.orgName, report_id, approval_sent: true },
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Step 14: MCP Tasks - task handle maps to a Workflow instance (report id).
  // Fallback tools (start_sales_report/get_report_status) remain for clients
  // that do not support Tasks.
  // ---------------------------------------------------------------------------

  const reportTaskStatus = (record: ReportRecord): string => {
    switch (record.status) {
      case "published":
        return "completed";
      case "refused":
      case "failed":
      case "expired":
        return "failed";
      case "cancelled":
        return "cancelled";
      case "awaiting_approval":
        return "input_required";
      default:
        return "working";
    }
  };

  const taskFromRecord = (record: ReportRecord): Record<string, unknown> => ({
    taskId: record.report_id,
    status: reportTaskStatus(record),
    statusMessage: record.refusal_reason ?? record.error ?? record.current_step ?? undefined,
    createdAt: record.created_at,
    lastUpdatedAt: record.updated_at,
    ttlMs: null,
    pollIntervalMs: 2000,
  });

  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report (MCP task)",
      description:
        "Start a year-end sales report as an MCP Task. Returns a task handle immediately; poll tasks/get for status and fetch tasks/result when completed. Clients without Tasks support should use start_sales_report and get_report_status.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).optional().describe("Calendar year to report on (default: this year)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ year }) => {
      const limited = await takeWriteSlot();
      if (limited) return limited;
      const reportYear = year ?? new Date().getUTCFullYear();
      const reportId = `rep-${crypto.randomUUID()}`;

      try {
        await db.forTenant(identity.orgId, ({ query }) =>
          query(INSERT_REPORT_SQL, [identity.orgId, reportId, identity.userId, reportYear]),
        );
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: databaseErrorText(error) }] };
      }

      const params: ReportParams = {
        orgId: identity.orgId,
        orgName: identity.orgName,
        userId: identity.userId,
        requestId: reportId,
        year: reportYear,
      };

      try {
        await reports.start(reportId, params);
      } catch (error) {
        const reason = error instanceof ReportSetupError ? error.message : String(error);
        try {
          await db.forTenant(identity.orgId, ({ query }) =>
            query(MARK_REPORT_STEP_SQL, [identity.orgId, reportId, "failed", "start", null, reason]),
          );
        } catch {}
        return { isError: true, content: [{ type: "text", text: `Could not start report ${reportId}: ${reason}` }] };
      }

      const record = await db.forTenant(identity.orgId, async ({ query }) => {
        const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, reportId]);
        return (row as ReportRecord | undefined) ?? null;
      });
      const task = record
        ? taskFromRecord(record)
        : { taskId: reportId, status: "working", createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString(), ttlMs: null, pollIntervalMs: 2000 };
      return {
        content: [{ type: "text", text: `Started report task ${reportId} for ${reportYear}. Poll tasks/get for status.` }],
        structuredContent: { task, report_id: reportId, year: reportYear },
        // ext-tasks CreateTaskResult discriminator
        resultType: "task",
        ...task,
      } as any;
    },
  );

  const taskServer = server.server as any;
  taskServer.registerCapabilities({
    tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } },
  } as any);

  taskServer.setRequestHandler("tasks/get", { params: z.object({ taskId: z.string() }), result: z.any() }, async (params: any) => {
    const taskId = params?.taskId;
    const record = await db.forTenant(identity.orgId, async ({ query }) => {
      const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, taskId]);
      return (row as ReportRecord | undefined) ?? null;
    });
    if (!record) throw new Error(`There is no task ${taskId} in ${identity.orgName}.`);
    const task = taskFromRecord(record);
    if (record.status === "awaiting_approval") {
      return {
        ...task,
        inputRequests: {
          approval: {
            requestId: "approval",
            elicitation: {
              message: `Report ${record.report_id} for ${record.report_year} is ready. Approve publishing it?`,
              requestedSchema: {
                type: "object",
                properties: { approve: { type: "boolean", title: "Approve and publish" } },
                required: ["approve"],
              },
            },
          },
        },
      };
    }
    return task;
  });

  taskServer.setRequestHandler("tasks/result", { params: z.object({ taskId: z.string() }), result: z.any() }, async (params: any) => {
    const taskId = params?.taskId;
    const record = await db.forTenant(identity.orgId, async ({ query }) => {
      const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, taskId]);
      return (row as ReportRecord | undefined) ?? null;
    });
    if (!record) throw new Error(`There is no task ${taskId} in ${identity.orgName}.`);
    if (record.status !== "published") {
      throw new Error(`Task ${taskId} is not completed (status: ${record.status}).`);
    }
    const result = record.summary
      ? { content: [{ type: "text", text: describeReport(record.summary) }], structuredContent: { company: identity.orgName, report: record } }
      : { content: [{ type: "text", text: describeReportStatus(record) }], structuredContent: { company: identity.orgName, report: record } };
    return { result };
  });

  taskServer.setRequestHandler("tasks/cancel", { params: z.object({ taskId: z.string() }), result: z.any() }, async (params: any) => {
    const taskId = params?.taskId;
    const record = await db.forTenant(identity.orgId, async ({ query }) => {
      const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, taskId]);
      return (row as ReportRecord | undefined) ?? null;
    });
    if (!record) throw new Error(`There is no task ${taskId} in ${identity.orgName}.`);
    if (["published", "refused", "expired", "failed", "cancelled"].includes(record.status)) {
      return taskFromRecord(record);
    }
    await reports.cancel(record.report_id);
    await db.forTenant(identity.orgId, ({ query }) =>
      query(MARK_REPORT_STEP_SQL, [identity.orgId, record.report_id, "cancelled", "cancelled", null, "Cancelled by the user."]),
    );
    const updated = await db.forTenant(identity.orgId, async ({ query }) => {
      const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, taskId]);
      return (row as ReportRecord | undefined) ?? record;
    });
    return taskFromRecord(updated);
  });

  taskServer.setRequestHandler("tasks/update", { params: z.object({ taskId: z.string(), inputResponses: z.any().optional() }), result: z.any() }, async (params: any) => {
    const taskId = params?.taskId;
    const responses = params?.inputResponses ?? {};
    const record = await db.forTenant(identity.orgId, async ({ query }) => {
      const [row] = await query<ReportRecord>(REPORT_BY_ID_SQL, [identity.orgId, taskId]);
      return (row as ReportRecord | undefined) ?? null;
    });
    if (!record) throw new Error(`There is no task ${taskId} in ${identity.orgName}.`);
    const approval = (responses as any)?.approval?.response;
    if (record.status === "awaiting_approval" && approval) {
      if (!isAdmin(identity)) {
        return { result: false };
      }
      // Re-check membership at run time is done by workflow publish step; here we forward approval.
      try {
        await reports.approve(record.report_id, { approverId: identity.userId, approverName: identity.userName });
      } catch {
        return { result: false };
      }
    }
    return { result: true };
  });

  // Step 15: events. Subscriptions live in the caller's Durable Object; recent
  // events live in Neon, scoped to the company.
  server.registerTool(
    "list_recent_events",
    {
      title: "List recent events",
      description:
        "Recent events for this company (new orders, crossed thresholds), newest first. Fallback for clients that do not support the MCP Events extension: call this to see what happened since the last check. Events never cross companies.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(MAX_RECENT_EVENT_LIMIT).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ limit }) => {
      const n = clampRecentEventLimit(limit);
      const rows = await db.forTenant(identity.orgId, async ({ query }) =>
        query(LIST_RECENT_EVENTS_SQL, [identity.orgId, n]),
      );
      const records = rows.map((row) => ({
        event_id: String(row.event_id),
        name: String(row.name),
        created_at: String(row.created_at),
        payload: (row.payload as Record<string, unknown>) ?? {},
      }));
      if (records.length === 0) {
        return { content: [{ type: "text", text: `No recent events for ${identity.orgName}.` }] };
      }
      const text = records.map((r) => `${r.created_at}  ${r.name}  ${JSON.stringify(r.payload)}`).join("\n");
      return {
        content: [{ type: "text", text: `Recent events for ${identity.orgName}:\n${text}` }],
        structuredContent: { company: identity.orgName, events: records },
      };
    },
  );

  server.registerTool(
    "subscribe_events",
    {
      title: "Subscribe to events",
      description:
        "Subscribe this user to an event name (order.created, sales.threshold_reached) so the client is notified when it happens. Stored in the user's own Durable Object.",
      inputSchema: z.object({
        event: z.enum(["order.created", "sales.threshold_reached"]).describe("The event to subscribe to."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ event }) => {
      await state.subscribeEvent(event);
      return { content: [{ type: "text", text: `Subscribed to ${event}.` }] };
    },
  );

  server.registerTool(
    "unsubscribe_events",
    {
      title: "Unsubscribe from events",
      description: "Stop receiving an event this user previously subscribed to.",
      inputSchema: z.object({
        event: z.enum(["order.created", "sales.threshold_reached"]).describe("The event to unsubscribe from."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ event }) => {
      const changed = await state.unsubscribeEvent(event);
      return {
        content: [
          {
            type: "text",
            text: changed ? `Unsubscribed from ${event}.` : `You were not subscribed to ${event}.`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "set_sales_threshold",
    {
      title: "Set the sales threshold",
      description:
        "Set the monthly sales total at which a sales.threshold_reached event fires. Pass 0 to disable. Stored per user in their Durable Object.",
      inputSchema: z.object({
        threshold: z.number().min(0).max(1_000_000_000).describe("Monthly total that triggers the event."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ threshold }) => {
      await state.setEventThreshold(threshold);
      return {
        content: [
          {
            type: "text",
            text: threshold === 0
              ? "Sales threshold disabled."
              : `Sales threshold set to ${threshold}. A sales.threshold_reached event fires once per month when monthly sales reach it.`,
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Step 20: the plan screen and the upgrade path.
  //
  // Neither tool spends a call from the allowance (see GUARD_EXEMPT_TOOLS): a
  // company at its limit still has to be able to see why and to pay.
  // ---------------------------------------------------------------------------

  const planText = (snapshot: PlanSnapshot): string => {
    const plan = snapshot.plan;
    return [
      `${identity.orgName} is on the ${plan.name} plan ($${plan.priceUsd}/month, ${snapshot.status}).`,
      `${snapshot.used} of ${snapshot.limit} tool calls used in ${snapshot.period}; ${snapshot.remaining} left this month. Usage is counted per company, in the company's own meter.`,
      `Included: the dashboard${plan.features.imports ? ", bulk order imports" : ""}${plan.features.reports ? ", year-end sales reports" : ""}.`,
      plan.features.imports ? "" : "Bulk imports are not part of this plan.",
      plan.features.reports ? "" : "Year-end reports are not part of this plan.",
      isAdmin(identity)
        ? "To change the plan, call upgrade_plan; the server creates a Stripe Checkout link and card details are typed on Stripe's page, never in this chat."
        : `Only an owner or admin of ${identity.orgName} can change the plan; your role is ${identity.role}.`,
      "A plan changes only when Stripe's webhook says a payment succeeded, so an upgrade is never instant.",
    ]
      .filter(Boolean)
      .join("\n");
  };

  server.registerTool(
    "get_my_plan",
    {
      title: "My plan and usage",
      description: [
        "Show this company's plan, its monthly tool-call allowance, how many calls it has used this month, what the plan includes, and how to upgrade.",
        "Use it when someone asks what plan they are on, why a tool was refused, how much they have left, or how to upgrade.",
        "It opens a small screen showing the same numbers, and it never contains a checkout form.",
      ].join(" "),
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: WIDGET_URIS.plan } },
    },
    async () => {
      if (!billing) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Billing is not configured on this server, so there is no plan to show.",
            },
          ],
        };
      }

      try {
        const snapshot = await billing.snapshot();
        return {
          content: [{ type: "text", text: planText(snapshot) }],
          structuredContent: buildPlanScreen(identity, snapshot, {
            canUpgrade: isAdmin(identity),
            upgradeUrl: null,
          }),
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
    "upgrade_plan",
    {
      title: "Upgrade the company's plan",
      description: [
        "Start a Stripe Checkout for this company and return a URL the person opens in their browser, where they pay.",
        "Only an owner or admin of the company may call it; a member is refused on the server.",
        "Card details never pass through the chat: the link goes to Stripe's own page. The plan changes only when Stripe's webhook confirms the payment, never when this tool returns.",
      ].join(" "),
      inputSchema: z.object({
        plan: z.enum(["pro", "team"]).describe("The plan to buy: pro ($29/month) or team ($99/month)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ plan }) => {
      if (!isAdmin(identity)) {
        audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "upgrade_plan", outcome: "denied", detail: "not an admin" });
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Only an owner or admin of ${identity.orgName} can change its plan; your role is ${identity.role}. Ask an admin to upgrade. Nothing was charged.`,
            },
          ],
        };
      }

      if (!billing) {
        return {
          isError: true,
          content: [
            { type: "text", text: "Billing is not configured on this server, so no checkout can be started." },
          ],
        };
      }

      const result = await billing.startCheckout(plan);
      if ("error" in result) {
        return { isError: true, content: [{ type: "text", text: result.error }] };
      }

      audit({ at: new Date().toISOString(), orgId: identity.orgId, userId: identity.userId, tool: "upgrade_plan", outcome: "ok", detail: `checkout started for ${plan}` });

      return {
        content: [
          {
            type: "text",
            text: [
              `Stripe Checkout is ready for ${identity.orgName} on the ${PLANS[plan].name} plan ($${PLANS[plan].priceUsd}/month).`,
              `Open this link in a browser to pay: ${result.url}`,
              "Card details go to Stripe, never through this chat. The plan changes when Stripe's webhook confirms the payment; call get_my_plan afterwards to see it.",
            ].join("\n\n"),
          },
        ],
        // URL-mode elicitation: the host offers the link; nothing is typed here.
        structuredContent: {
          input_required: true,
          plan,
          checkout_url: result.url,
          elicitation: {
            mode: "url",
            message: `Pay for the ${PLANS[plan].name} plan on Stripe's page. The plan changes when Stripe confirms the payment.`,
            url: result.url,
          },
          fallback: { type: "link", url: result.url },
        },
      };
    },
  );

  // Step 09: the screens themselves. Tools point at these URIs; the pages are
  // served as ui:// resources with the MCP Apps mime type.
  registerWidgetResources(server);

  // Step 10: the shared skill and this company's own playbook, served over the
  // Skills over MCP extension. One extension per server, built per request.
  registerSkills(server, { identity, db });

  return server;
}

// The Worker's classes are resolved by the `durable_objects` and `workflows`
// bindings in wrangler.jsonc, so they have to be exported from the entry module.
export { UserState } from "./user-state";
export { SalesReportWorkflow } from "./reports";
export { UsageMeter } from "./usage-meter";

const jsonRpcError = (status: number, message: string): Response =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status, headers: { "cache-control": "no-store" } },
  );

export default {
  /**
   * Step 12: the queue consumer.
   *
   * Cloudflare calls this with a batch of messages and the same Worker that
   * serves `/mcp`. A message that returns is acknowledged; a message that throws
   * (or calls `retry`) is delivered again, and after `max_retries` it goes to
   * the dead-letter queue instead of being lost.
   *
   * Each message is handled on its own, so one bad import cannot hold up the
   * rest of the batch. All the retry-safety lives in `processImportMessage`:
   * rows are claimed by (import, row number), tokens are re-checked at run time,
   * and a bad row is recorded rather than thrown.
   */
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    let auth: Auth;
    let db: Database;
    try {
      auth = getAuth(env as AppEnv, env.BETTER_AUTH_URL ?? "https://order-imports.invalid");
      db = getDatabase(env as AppEnv);
    } catch (error) {
      // Without auth or a database no message can be judged: retry them all
      // later rather than dropping work.
      console.error("order-imports: the consumer cannot start", error);
      for (const message of batch.messages) message.retry({ delaySeconds: 60 });
      return;
    }

    // Step 20: a company that cancelled while its import was queued must stop
    // at the next run-time check, not finish on a plan it no longer has.
    const planCheck = async (orgId: string) => {
      const record = await readPlan(db, orgId);
      const plan = PLANS[record.plan];
      return plan.features.imports
        ? { allowed: true, reason: "" }
        : {
            allowed: false,
            reason: `This company is on the ${plan.name} plan, which does not include bulk imports, so the import was stopped. Nothing more was written. An owner or admin can change the plan with upgrade_plan.`,
          };
    };

    for (const message of batch.messages) {
      const body = message.body as any;

      // Step 15: event messages carry `eventId` + `name`; import messages carry `importId`.
      if (body && typeof body.eventId === "string" && typeof body.name === "string") {
        const eventBody = body as EventMessage;
        try {
          const outcome = await processEventMessage({ auth, db }, eventBody);
          console.log(`events ${eventBody.eventId} ${eventBody.name}: ${JSON.stringify(outcome)}`);
          message.ack();
        } catch (error) {
          console.error(`events ${eventBody.eventId}: retrying`, error);
          message.retry({ delaySeconds: 30 });
        }
        continue;
      }

      const importBody = body as ImportMessage;
      const importId = importBody?.importId ?? "unknown";
      const position = importBody?.batch ?? -1;

      try {
        const outcome = await processImportMessage({ auth, db, planCheck }, importBody);
        console.log(`order-imports ${importId} batch ${position}: ${JSON.stringify(outcome)}`);
        message.ack();
      } catch (error) {
        console.error(`order-imports ${importId} batch ${position}: retrying`, error);
        message.retry({ delaySeconds: 30 });
      }
    }
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // Step 18: which release is live? Cloudflare fills CF_VERSION_METADATA in on
    // every deploy, so this answers "is production on the version I just
    // shipped?" from a URL, and the response says which environment it is.
    // It is answered before auth is built: a smoke test should still tell you
    // what is deployed when the auth setup itself is misconfigured.
    if (url.pathname === "/version") {
      const version = (env as { CF_VERSION_METADATA?: { id?: string; tag?: string; timestamp?: string } })
        .CF_VERSION_METADATA;
      return Response.json(
        {
          worker: "learn-mcp-step-20",
          environment: (env as { ENVIRONMENT?: string }).ENVIRONMENT ?? "development",
          version: version?.id ?? "dev",
          tag: version?.tag ?? null,
          deployedAt: version?.timestamp ?? null,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    // Step 20: Stripe's webhook.
    //
    // Public URL, so the signature is the authentication: an HMAC over the raw
    // body with the endpoint's signing secret, checked against the clock so an
    // old delivery cannot be replayed. Nothing in the body is trusted until that
    // check passes, and even then only the event id and the session id are used.
    if (url.pathname === "/stripe/webhook") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

      // The exact bytes: re-serialising the JSON would change the signature.
      const raw = await request.text();
      const check = await verifyStripeSignature(
        raw,
        request.headers.get("stripe-signature"),
        (env as StripeEnv).STRIPE_WEBHOOK_SECRET,
      );
      if (!check.ok) return Response.json({ error: check.reason }, { status: 400 });

      const event = parseStripeEvent(raw);
      if (!event) return Response.json({ error: "The body is not a Stripe event." }, { status: 400 });

      let billingDb: Database;
      try {
        billingDb = getDatabase(env as AppEnv);
      } catch (error) {
        if (error instanceof DatabaseSetupError) {
          return Response.json({ error: error.message }, { status: 500 });
        }
        throw error;
      }

      try {
        const outcome = await applyStripeWebhookEvent(billingDb, event);
        console.log(`stripe ${event.id} ${event.type}: ${outcome.status}`);
        // A duplicate or ignored event is still "received": answering 2xx stops
        // Stripe from delivering it again for days.
        return Response.json(
          { received: true, outcome },
          { headers: { "cache-control": "no-store" } },
        );
      } catch (error) {
        // 500 asks Stripe to deliver again, which is right for a database blip.
        console.error(`stripe ${event.id}: failed`);
        return Response.json(
          { error: redactSecrets(error instanceof Error ? error.message : String(error)) },
          { status: 500 },
        );
      }
    }

    // Step 20: the two pages Stripe sends the browser back to. They only report;
    // the plan changes in the webhook, never because someone opened a page.
    if (url.pathname === "/billing/success" || url.pathname === "/billing/cancelled") {
      const paid = url.pathname === "/billing/success";
      const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${paid ? "Payment received" : "Checkout cancelled"}</title>
<style>body{font-family:system-ui,sans-serif;max-width:38rem;margin:12vh auto;padding:0 1.5rem;line-height:1.6}</style>
</head><body>
<h1>${paid ? "Thank you" : "Nothing was charged"}</h1>
<p>${
        paid
          ? "Stripe has your payment. The plan changes when Stripe's webhook confirms it, usually within a few seconds; then ask the assistant for your plan again. You can close this page."
          : "The checkout was cancelled, so no payment was taken and the plan is unchanged. You can close this page."
      }</p>
</body></html>`;
      return new Response(html, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }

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
          // Step 16: token audience / issuer / expiry checks (no passthrough).
          // A token minted for another server, another issuer, or an expired one
          // is refused before any tool runs. The token is never forwarded to
          // Neon, Workers AI or any other service.
          const now = Math.floor(Date.now() / 1000);
          const expectedAudience = (env.BETTER_AUTH_URL ?? new URL(request.url).origin).replace(/\/$/, "");
          const iss = typeof claims.iss === "string" ? claims.iss : "";
          const aud = claims.aud;
          const audList = Array.isArray(aud) ? aud : (typeof aud === "string" ? [aud] : []);
          const exp = typeof claims.exp === "number" ? claims.exp : 0;
          const iat = typeof claims.iat === "number" ? claims.iat : 0;

          if (!iss || !iss.startsWith(expectedAudience)) {
            audit({ at: new Date().toISOString(), orgId: "unknown", userId: typeof claims.sub === "string" ? claims.sub : "unknown", tool: "/mcp", outcome: "denied", detail: "token issuer mismatch" });
            return jsonRpcError(401, "The token was issued for a different server and was refused.");
          }
          if (!audList.includes(expectedAudience) && !audList.includes(`${expectedAudience}/mcp`)) {
            audit({ at: new Date().toISOString(), orgId: "unknown", userId: typeof claims.sub === "string" ? claims.sub : "unknown", tool: "/mcp", outcome: "denied", detail: "token audience mismatch" });
            return jsonRpcError(401, "The token is not for this server and was refused.");
          }
          if (exp > 0 && exp < now) {
            return jsonRpcError(401, "The token has expired. Sign in again.");
          }
          if (iat > 0 && iat > now + 60) {
            return jsonRpcError(401, "The token is not valid yet.");
          }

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

          let state: UserStateStore;
          try {
            // Step 11: the caller's own object. The name is built from the
            // verified company and user, never from anything a tool can send.
            state = getUserState(env, identity);
          } catch (error) {
            if (error instanceof UserStateSetupError) {
              return jsonRpcError(500, error.message);
            }
            throw error;
          }

          // Step 20: the plan check in front of every tool call.
          //
          // It runs on the request, not inside each tool, so a tool added later
          // cannot forget it. The company comes from the verified token, the
          // plan from Neon, and the count from the company's own meter. The two
          // billing tools are exempt so a company at its limit can still see why
          // and pay.
          let usage;
          try {
            usage = getUsageMeter(env as { USAGE_METER?: DurableObjectNamespace }, identity.orgId);
          } catch (error) {
            if (error instanceof UsageMeterSetupError) {
              return jsonRpcError(500, error.message);
            }
            throw error;
          }

          const billingDeps: BillingDeps = {
            identity,
            db,
            usage,
            env: env as StripeEnv,
            baseUrl: baseURL,
          };

          if (mcpRequest.method === "POST") {
            let call: { id: unknown; name: string } | null = null;
            try {
              // `clone()` leaves the body the MCP handler reads untouched.
              call = parseToolCall(JSON.parse(await mcpRequest.clone().text()));
            } catch {
              // Not JSON we can read (an empty body, a batch): the handler below
              // answers it, and the gate stays out of the way.
            }

            if (call && !GUARD_EXEMPT_TOOLS.has(call.name)) {
              try {
                const gate = await takeToolCall(billingDeps, call.name);
                if (!gate.allowed) {
                  audit({
                    at: new Date().toISOString(),
                    orgId: identity.orgId,
                    userId: identity.userId,
                    tool: call.name,
                    outcome: "denied",
                    detail: `plan ${gate.snapshot.plan.id}, ${gate.snapshot.used}/${gate.snapshot.limit} in ${gate.snapshot.period}`,
                  });
                  return Response.json(
                    {
                      jsonrpc: "2.0",
                      id: call.id,
                      result: {
                        content: [{ type: "text", text: gate.message }],
                        isError: true,
                      },
                    },
                    { headers: { "cache-control": "no-store" } },
                  );
                }
              } catch (error) {
                // A plan that cannot be read is a limit that cannot be enforced:
                // refuse the call rather than let it through.
                return jsonRpcError(500, databaseErrorText(error));
              }
            }
          }

          // Built per request, because the tools act for this caller. The
          // server is stateless, so nothing is lost by not sharing one, and the
          // per-user state lives in that user's Durable Object instead.
          // The bindings go to the tools too: the AI binding is how a question and
          // a passage become comparable numbers.
          // Step 12: the producer side of the queue. The binding is read when a
          // tool sends, so a missing queue breaks only bulk_import_orders and
          // not every other tool.
          const queue: ImportQueue = {
            async sendBatch(messages) {
              const binding = (env as { IMPORT_QUEUE?: Queue<ImportMessage> }).IMPORT_QUEUE;
              if (!binding) {
                throw new Error(
                  "IMPORT_QUEUE is not bound. Add the `queues` producer and consumer entries to wrangler.jsonc, create the queue with `npx wrangler queues create order-imports`, and deploy again.",
                );
              }
              await binding.sendBatch(messages);
            },
          };

          const handler = createMcpHandler(() =>
            createStockroomServer({
              auth,
              identity,
              db,
              state,
              queue,
              eventsQueue: {
                async sendBatch(messages) {
                  const binding = (env as { IMPORT_QUEUE?: Queue<unknown> }).IMPORT_QUEUE;
                  if (!binding) {
                    throw new Error(
                      "IMPORT_QUEUE is not bound. Create the queue with `npx wrangler queues create order-imports` and deploy again.",
                    );
                  }
                  await binding.sendBatch(messages);
                },
              },
              reports: getReportRuns(env as { SALES_REPORT?: unknown }),
              env: env as unknown as EmbedderEnv,
              billing: {
                snapshot: () => readPlanSnapshot(billingDeps),
                startCheckout: (plan) => startCheckout(billingDeps, plan),
              },
            }),
          );

          // Step 17: structured observability for every MCP request. No secrets,
          // no full personal data, just enough to answer "who did what, when".
          // Step 18 adds the release: Cloudflare's version id, so a line in the
          // logs can be tied to the deploy that produced it.
          const release =
            (env as { CF_VERSION_METADATA?: { id?: string } }).CF_VERSION_METADATA?.id ?? "dev";
          const startedAt = Date.now();
          let response: Response;
          try {
            response = await handler(mcpRequest, env, ctx);
          } catch (error) {
            console.log(JSON.stringify({
              level: "error",
              at: new Date().toISOString(),
              tool: "/mcp",
              orgId: identity.orgId,
              userId: identity.userId,
              durationMs: Date.now() - startedAt,
              version: release,
              error: error instanceof Error ? error.name : "unknown",
            }));
            throw error;
          }
          console.log(JSON.stringify({
            level: "info",
            at: new Date().toISOString(),
            tool: "/mcp",
            orgId: identity.orgId,
            userId: identity.userId,
            durationMs: Date.now() - startedAt,
            status: response.status,
            version: release,
          }));
          return response;
        },
        { resource: `${baseURL}/mcp` },
      )(request);
    }

    // Everything Better Auth serves: sign-in, the OAuth endpoints, the JWKS and
    // the discovery documents MCP clients read.
    //
    // The OAuth provider and the MCP plugin already serve the discovery
    // documents at the exact paths clients ask for, including the RFC 8414
    // path-insertion form (/.well-known/oauth-authorization-server/api/auth)
    // and the RFC 9728 protected-resource metadata at the origin root
    // (/.well-known/oauth-protected-resource and its /mcp suffix). Those must
    // reach auth.handler with the request unchanged; rewriting them under
    // /api/auth 404s them and breaks client discovery.
    //
    // Only the BARE origin-root documents (no issuer path) are not served by the
    // provider, so those alone are rewritten to the Better Auth basePath form
    // (/api/auth/.well-known/oauth-authorization-server).
    if (
      url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/openid-configuration"
    ) {
      const rewritten = new URL(request.url);
      rewritten.pathname = `/api/auth${url.pathname}`;
      return auth.handler(new Request(rewritten, request));
    }
    if (url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (url.pathname.startsWith("/api/auth")) {
      return auth.handler(request);
    }

    if (url.pathname === "/sign-in") return signInPage(auth, request);
    if (url.pathname === "/consent") return consentPage(auth, request);
    if (url.pathname === "/welcome") return welcomePage(auth, request);
    if (url.pathname === "/") return homePage();

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
