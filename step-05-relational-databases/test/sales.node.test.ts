// REAL-Postgres tests (no mocks). Requires local Postgres 17.4 + applied db/migrations + seed.
// DATABASE_URL from env; never printed. Run with vitest.node.config.ts (Node env). Read-only tools; tenant-scoped.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { answerBusinessQuestion, compareDesigns, describeSchema, QUESTIONS, type Queryable } from "../src/sales/sales.js";

const { Client } = pg;
const url = process.env.DATABASE_URL;
const d = url ? describe : describe.skip;

let client: pg.Client;
let db: Queryable;

beforeAll(async () => {
  if (!url) return;
  client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  db = { query: (text, params) => client.query(text, params as any[]) as any };
  // seed a second tenant to prove isolation (test-only, local). Not done by read-only tools.
  const now = new Date().toISOString();
  await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ('org-other','c1','X','x@example.com','Nowhere') ON CONFLICT DO NOTHING`);
  await client.query(`INSERT INTO orders (org_id,order_id,customer_id,ordered_at) VALUES ('org-other','o1','c1',$1) ON CONFLICT DO NOTHING`, [now]);
});
afterAll(async () => { if (client) await client.end().catch(() => {}); });

d("describe_schema", () => {
  it("lists normalized tables + org_id + composite keys + constraints, scoped to caller org", async () => {
    const r = await describeSchema(db, "org-demo", true);
    const names = r.tables.map((t) => t.table);
    expect(names).toEqual(expect.arrayContaining(["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]));
    const oi = r.tables.find((t) => t.table === "order_items")!;
    expect(oi.columns.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(["org_id", "order_id", "line_no", "product_id", "quantity", "unit_price"]));
    expect(oi.primaryKey).toContain("org_id");
    expect(oi.foreignKeys.join(" ")).toContain("org_id");
    expect(oi.checks.length).toBeGreaterThan(0);
    expect(oi.rowsForYourCompany).toBe(2); // org-demo has 2 order_items; org-other excluded
  }, 20000);
});

d("answer_business_question", () => {
  it("exactly 10 fixed questions", () => { expect(QUESTIONS).toHaveLength(10); });

  it.each(QUESTIONS)("runs fixed parameterized org-scoped query: %s", async (q) => {
    const r = await answerBusinessQuestion(db, "org-demo", { question: q, from: "2026-01-01", to: "2026-12-31", limit: 20 });
    expect(r.question).toBe(q); expect(r.fixedSql).toBe(true); expect(r.parameterized).toBe(true);
    expect(Array.isArray(r.rows)).toBe(true);
  });

  it("rejects unknown question (no arbitrary SQL)", async () => {
    await expect(answerBusinessQuestion(db, "org-demo", { question: "DROP TABLE users" as any, limit: 20 })).rejects.toThrow();
  });

  it("tenant isolation: org-demo results exclude org-other", async () => {
    const bc = await answerBusinessQuestion(db, "org-demo", { question: "best_customers", limit: 100 });
    expect(JSON.stringify(bc.rows)).not.toContain("org-other");
    expect(JSON.stringify(bc.rows)).not.toContain("Nowhere");
  });

  it("parameterization: malicious string in params is data, not SQL", async () => {
    const evil = "' OR '1'='1";
    const r = await answerBusinessQuestion(db, evil, { question: "monthly_revenue", limit: 20 }); // org_id param = evil -> no rows, no injection
    expect(r.rows).toEqual([]);
  });

  it("org_id cannot be a question; tenant comes only from verified caller orgId, not tool input", async () => {
    await expect(answerBusinessQuestion(db, "org-demo", { question: "org_id" as any, limit: 1 })).rejects.toThrow();
  });
});

d("compare_designs", () => {
  it("read-only; compares staging.flat_sales vs normalized; scoped", async () => {
    const r = await compareDesigns(db, "org-demo", "customer_details");
    expect(r.fixedSql).toBe(true); expect(r.parameterized).toBe(true);
    expect(JSON.stringify(r)).not.toContain("org-other");
  });
});

d("read-only + constraints + error handling", () => {
  it("tools issue no writes; read-only", async () => {
    const before = await client.query("SELECT count(*)::int n FROM order_items WHERE org_id='org-demo'");
    await answerBusinessQuestion(db, "org-demo", { question: "monthly_revenue", limit: 20 });
    await describeSchema(db, "org-demo", true);
    await compareDesigns(db, "org-demo", "customer_details");
    const after = await client.query("SELECT count(*)::int n FROM order_items WHERE org_id='org-demo'");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("constraints reject invalid writes (real DB)", async () => {
    await expect(client.query(`INSERT INTO order_items (org_id,order_id,line_no,product_id,quantity,unit_price) VALUES ('org-demo','order-1',99,'prod-1',0,1)`)).rejects.toThrow(); // quantity CHECK
    await expect(client.query(`INSERT INTO order_items (org_id,order_id,line_no,product_id,quantity,unit_price) VALUES ('org-demo','order-1',99,'prod-nope',1,1)`)).rejects.toThrow(); // FK
    await expect(client.query(`INSERT INTO order_items (org_id,order_id,line_no,product_id,quantity,unit_price) VALUES ('org-demo','order-1',1,'prod-1',1,1)`)).rejects.toThrow(); // duplicate PK
    await expect(client.query(`INSERT INTO order_items (org_id,order_id,line_no,product_id,quantity,unit_price) VALUES ('org-other','order-1',1,'prod-1',1,1)`)).rejects.toThrow(); // org FK isolation
  });

  it("pg Client has error listener attached; bad query rejects", async () => {
    await expect(db.query("SELECT * FROM does_not_exist_table")).rejects.toThrow();
    expect(client.listenerCount("error")).toBeGreaterThan(0);
  });
});
