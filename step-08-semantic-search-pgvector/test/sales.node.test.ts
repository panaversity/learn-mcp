// REAL-Postgres tests (no mocks). Requires a real Postgres test DB (globalSetup) with applied migrations.
// Step 06: CONNECTOR role + forTenant; tenant-scoped; row-level security forced. No secrets printed.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { answerBusinessQuestion, compareDesigns, describeSchema, QUESTIONS } from "../src/sales/sales.js";
import { forTenant } from "../src/sales/db.js";
import { connect, connectorUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

let client: pg.Client;
const ORG_A = "org-demo";

beforeAll(async () => { client = await connect(connectorUrl()); });
afterAll(async () => { if (client) await client.end().catch(() => {}); });

const d = describe;

d("describe_schema", () => {
  it("lists normalized tables + org_id + composite keys + constraints, scoped to caller org", async () => {
    const r = await forTenant({ orgId: ORG_A, db: client }, (db) => describeSchema(db, ORG_A, true));
    const names = r.tables.map((t) => t.table);
    expect(names).toEqual(expect.arrayContaining(["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]));
    const oi = r.tables.find((t) => t.table === "order_items")!;
    expect(oi.columns.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(["org_id", "order_id", "line_no", "product_id", "quantity", "unit_price"]));
    expect(oi.primaryKey).toContain("org_id");
    expect(oi.foreignKeys.join(" ")).toContain("org_id");
    expect(oi.checks.length).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toContain("org-other");
  }, 20000);
});

d("answer_business_question", () => {
  it("exactly 10 fixed questions", () => { expect(QUESTIONS).toHaveLength(10); });

  it.each(QUESTIONS)("runs fixed parameterized org-scoped query: %s", async (q) => {
    const r = await forTenant({ orgId: ORG_A, db: client }, (db) => answerBusinessQuestion(db, ORG_A, { question: q, from: "2026-01-01", to: "2026-12-31", limit: 20 }));
    expect(r.question).toBe(q); expect(r.fixedSql).toBe(true); expect(r.parameterized).toBe(true);
    expect(Array.isArray(r.rows)).toBe(true);
  });

  it("rejects unknown question (no arbitrary SQL)", async () => {
    await expect(forTenant({ orgId: ORG_A, db: client }, (db) => answerBusinessQuestion(db, ORG_A, { question: "DROP TABLE users" as any, limit: 20 }))).rejects.toThrow();
  });

  it("tenant isolation: org-demo results exclude org-other", async () => {
    const bc = await forTenant({ orgId: ORG_A, db: client }, (db) => answerBusinessQuestion(db, ORG_A, { question: "best_customers", limit: 100 }));
    expect(JSON.stringify(bc.rows)).not.toContain("org-other");
    expect(JSON.stringify(bc.rows)).not.toContain("Nowhere");
    expect(JSON.stringify(bc.rows)).not.toContain("Other Co");
  });

  it("parameterization: malicious string in params is data, not SQL", async () => {
    const evil = "' OR '1'='1";
    const r = await forTenant({ orgId: ORG_A, db: client }, (db) => answerBusinessQuestion(db, evil, { question: "monthly_revenue", limit: 20 }));
    expect(r.rows).toEqual([]);
  });
});

d("compare_designs", () => {
  it("read-only; compares staging.flat_sales vs normalized; scoped", async () => {
    const r = await forTenant({ orgId: ORG_A, db: client }, (db) => compareDesigns(db, ORG_A, "customer_details"));
    expect(r.fixedSql).toBe(true); expect(r.parameterized).toBe(true);
    expect(JSON.stringify(r)).not.toContain("org-other");
  });
});

d("read-only + no writes", () => {
  it("tools issue no writes; read-only", async () => {
    const before = await forTenant({ orgId: ORG_A, db: client }, async (db) => (await db.query("SELECT count(*)::int n FROM order_items WHERE org_id=$1", [ORG_A])).rows[0].n);
    await forTenant({ orgId: ORG_A, db: client }, (db) => answerBusinessQuestion(db, ORG_A, { question: "monthly_revenue", limit: 20 }));
    await forTenant({ orgId: ORG_A, db: client }, (db) => describeSchema(db, ORG_A, true));
    await forTenant({ orgId: ORG_A, db: client }, (db) => compareDesigns(db, ORG_A, "customer_details"));
    const after = await forTenant({ orgId: ORG_A, db: client }, async (db) => (await db.query("SELECT count(*)::int n FROM order_items WHERE org_id=$1", [ORG_A])).rows[0].n);
    expect(after).toBe(before);
  });

  it("pg Client has error listener attached; bad query rejects", async () => {
    await expect(forTenant({ orgId: ORG_A, db: client }, (db) => db.query("SELECT * FROM does_not_exist_table"))).rejects.toThrow();
    expect(client.listenerCount("error")).toBeGreaterThan(0);
  });
});
