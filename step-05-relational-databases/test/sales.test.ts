import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer, formatRows } from "../src/index";
import {
  DEMO_ORG_ID,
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
 * Step 05 without a database: the rules that keep the tools safe.
 *
 * The queries themselves are checked against a real Neon branch by
 * `npm run db:migrate` and by the manual tests in NOTES.md; here we prove the
 * properties a mistake would quietly break: every query is company-scoped, no
 * query comes from the model, and the tool list is what we think it is.
 */

const orgId = "org_stockroom";

/** Every reviewed query about sales data must take the company as $1. */
const COMPANY_SCOPED_SQL = [
  ...Object.values(QUESTIONS).map((question) => question.sql),
  FLAT_STATS_SQL,
  NORMALIZED_STATS_SQL,
  ...SEED_STATEMENTS.map((statement) => statement.text),
];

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
    const ranked = questionQuery("top_products", orgId, 3);
    expect(ranked.params).toEqual([orgId, 3]);

    const single = questionQuery("average_order_value", orgId, 3);
    expect(single.params).toEqual([orgId]);
  });

  it("copies the demo year into the caller's company, never the other way round", () => {
    for (const statement of SEED_STATEMENTS) {
      expect(statement.text).toContain("$1");
      if (statement.text.trimStart().startsWith("insert")) {
        expect(statement.text).toContain("select $1");
        expect(statement.text).toContain("where org_id = $2");
      }
    }
    expect(DEMO_ORG_ID).toBe("demo");
  });

  it("binds one value per placeholder in every seed statement", () => {
    for (const statement of SEED_STATEMENTS) {
      const placeholders = [...statement.text.matchAll(/\$(\d+)/g)].map((match) =>
        Number(match[1]),
      );
      const highest = Math.max(...placeholders);
      expect(statement.params("org-under-test")).toHaveLength(highest);
    }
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
  query: async () => {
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
  it("registers the sales tools and keeps the role check", async () => {
    const handler = createMcpHandler(() =>
      createStockroomServer({ auth: stubAuth, identity, db: stubDb }),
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
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
      "seed_my_company_data",
    ]);
  });
});
