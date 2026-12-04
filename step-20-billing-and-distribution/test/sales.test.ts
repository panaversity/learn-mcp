import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";
import type { Auth } from "../src/auth";
import type { Database } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer, formatRows } from "../src/index";
import {
  CUSTOMER_EXISTS_SQL,
  INSERT_ORDER_LINE_SQL,
  INSERT_ORDER_SQL,
  ORDER_TOTALS_SQL,
  SUMMARY_GROUPINGS,
  decodeCursor,
  encodeCursor,
  listCustomersQuery,
  listOrdersQuery,
  listProductsQuery,
  salesSummaryQuery,
} from "../src/orders";
import {
  FLAT_STATS_SQL,
  NORMALIZED_STATS_SQL,
  QUESTIONS,
  QUESTION_NAMES,
  SCHEMA_COLUMNS_SQL,
  SCHEMA_KEYS_SQL,
  SEED_STATEMENTS,
  questionQuery,
} from "../src/sales";

/**
 * Step 06 without a database: the rules that keep the production tools safe.
 *
 * The queries themselves are exercised against a real Postgres by
 * `npm run db:migrate` and `npm run db:verify-rls`, and the row-level security
 * policies are checked in test/tenant-isolation.test.ts. Here we prove the
 * properties a small edit could quietly break: every query is company-scoped and
 * parameterized, pagination asks for the right page, prices never come from the
 * caller, and the tool list is what we think it is.
 */

const orgId = "org_stockroom";

/** Every reviewed query about sales data must take the company as $1. */
const COMPANY_SCOPED_SQL = [
  ...Object.values(QUESTIONS).map((question) => question.sql),
  FLAT_STATS_SQL,
  NORMALIZED_STATS_SQL,
  ...SEED_STATEMENTS.map((statement) => statement.text),
  listOrdersQuery(orgId, { limit: 5 }).text,
  ...SUMMARY_GROUPINGS.map((groupBy) => salesSummaryQuery(orgId, groupBy, { limit: 5 }).text),
  listCustomersQuery(orgId, 5).text,
  listProductsQuery(orgId, 5).text,
  CUSTOMER_EXISTS_SQL,
  INSERT_ORDER_SQL,
  INSERT_ORDER_LINE_SQL,
  ORDER_TOTALS_SQL,
];

/** The highest $n in a statement is the number of values it must be given. */
const highestPlaceholder = (text: string): number =>
  Math.max(0, ...[...text.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));

describe("fixed SQL", () => {
  it("offers exactly ten named questions", () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    expect(new Set(QUESTION_NAMES).size).toBe(10);
  });

  it("binds the company as $1 in every company-scoped query", () => {
    for (const text of COMPANY_SCOPED_SQL) {
      expect(text).toContain("$1");
    }
  });

  it("binds one value per placeholder in every reviewed query", () => {
    const statements = [
      listOrdersQuery(orgId, { limit: 5, from: "2026-01-01", customerId: "cust-01" }),
      ...SUMMARY_GROUPINGS.map((groupBy) =>
        salesSummaryQuery(orgId, groupBy, { from: "2026-01-01", limit: 5 }),
      ),
      listCustomersQuery(orgId, 5),
      listProductsQuery(orgId, 5),
      { text: INSERT_ORDER_LINE_SQL, params: [orgId, "ord-1", 0, 2, "drill-1"] },
      { text: INSERT_ORDER_SQL, params: [orgId, "ord-1", null, "cust-01"] },
      { text: ORDER_TOTALS_SQL, params: [orgId, "ord-1"] },
      { text: CUSTOMER_EXISTS_SQL, params: [orgId, "cust-01"] },
      ...SEED_STATEMENTS.map((statement) => ({
        text: statement.text,
        params: statement.params(orgId),
      })),
    ];

    for (const statement of statements) {
      expect(highestPlaceholder(statement.text)).toBe(statement.params.length);
    }
  });

  it("describes the schema from the live catalogue, not from a hard-coded list", () => {
    for (const text of [SCHEMA_COLUMNS_SQL, SCHEMA_KEYS_SQL]) {
      expect(text).toContain("pg_");
      expect(text).not.toContain("values (");
    }
  });

  it("scopes the question queries to the org_id column", () => {
    for (const question of Object.values(QUESTIONS)) {
      expect(question.sql).toContain("org_id = $1");
      // No query may take a table name, or a piece of SQL, from a parameter.
      expect(question.sql).not.toMatch(/execute|format\(/i);
    }
  });

  it("passes the limit only to the questions that rank rows", () => {
    expect(questionQuery("top_products", orgId, 3).params).toEqual([orgId, 3]);
    expect(questionQuery("average_order_value", orgId, 3).params).toEqual([orgId]);
  });

  it("copies the sample year from the demo schema into the caller's company", () => {
    for (const statement of SEED_STATEMENTS) {
      expect(statement.text).toContain("$1");
      if (statement.text.trimStart().startsWith("insert")) {
        expect(statement.text).toContain("select $1");
        // The source is the read-only sample schema, never another company's
        // rows in public.
        expect(statement.text).toMatch(/from demo\./);
        expect(statement.text).not.toMatch(/where org_id = \$2/);
      }
    }
  });
});

describe("list_orders pagination", () => {
  it("round-trips a cursor", () => {
    const cursor = { orderDate: "2026-03-14", orderId: "O1012" };
    const encoded = encodeCursor(cursor);

    expect(decodeCursor(encoded)).toEqual(cursor);
    // Opaque to the model: the date and id are not readable as plain text.
    expect(encoded).not.toContain("|");
    expect(encoded).not.toContain("O1012");
  });

  it("rejects a cursor it did not issue", () => {
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(encodeCursor({ orderDate: "yesterday", orderId: "x" }))).toBeNull();
  });

  it("asks for one extra row, so has_more is exact", () => {
    const { params } = listOrdersQuery(orgId, { limit: 10 });
    expect(params.at(-1)).toBe(11);
    expect(params[0]).toBe(orgId);
  });

  it("turns absent filters into bound nulls, never into SQL", () => {
    const { text, params } = listOrdersQuery(orgId, { limit: 5 });
    expect(params.slice(1, 7)).toEqual([null, null, null, null, null, null]);
    expect(text).not.toContain("${");
  });
});

describe("get_sales_summary", () => {
  it("caps the ranked groupings and never the month series", () => {
    expect(salesSummaryQuery(orgId, "product", { limit: 7 }).params.at(-1)).toBe(7);
    expect(salesSummaryQuery(orgId, "customer", { limit: 7 }).params.at(-1)).toBe(7);
    expect(salesSummaryQuery(orgId, "month", { limit: 7 }).params).toEqual([orgId, null, null]);
  });
});

describe("create_order", () => {
  it("takes the price from the catalogue, never from the request", () => {
    expect(INSERT_ORDER_LINE_SQL).toContain("p.list_price");
    // Five inputs: company, order, line number, quantity, product. No price.
    expect(highestPlaceholder(INSERT_ORDER_LINE_SQL)).toBe(5);
  });

  it("generates the order id in the database", () => {
    expect(INSERT_ORDER_SQL).toContain("values ($1, $2");
  });
});

describe("formatRows", () => {
  it("turns rows into a markdown table the model can quote", () => {
    expect(formatRows([{ product: "Hammer", units_sold: 45 }])).toBe(
      ["| product | units_sold |", "| --- | --- |", "| Hammer | 45 |"].join("\n"),
    );
  });

  it("says so when there is nothing to show", () => {
    expect(formatRows([])).toBe("No rows matched.");
  });
});

const stubAuth = { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth;

const stubDb: Database = {
  forTenant: async () => {
    throw new Error("this test must not reach the database");
  },
};

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

describe("tool list", () => {
  it("registers the production tools and keeps the role check", async () => {
    const handler = createMcpHandler(() =>
      createStockroomServer({ auth: stubAuth, identity, db: stubDb, state: memoryUserState(), queue: memoryQueue(), env: { CONFIRMATION_SECRET: "test-confirmation-secret" } }),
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

    expect(response.status).toBe(200);
    const body = (await response.json()) as { result?: { tools?: { name: string }[] } };
    const names = (body.result?.tools ?? []).map((tool) => tool.name).sort();

    expect(names).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "list_company_members",
      "list_customers",
      "list_orders",
      "list_products",
      "list_recent_events",
      "load_demo_policies",
      "open_dashboard",
      "open_order_form",
      "search_sales_policy",
      "seed_my_company_data",
      "set_sales_threshold",
      "start_sales_report",
      "submit_draft",
      "subscribe_events",
      "unsubscribe_events",
      "update_company_playbook",
      "upgrade_plan",
      "view_draft",
    ]);
  });
});
