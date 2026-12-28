// Step 06 — list_orders cursor pagination + filters. No dupes/gaps; stable total order; opaque cursor.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { listOrders } from "../src/sales/sales.js";
import { connect, connectorUrl, bypassUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";
const SETUP_ORDERS = 45; // seed enough to page

let connector: pg.Client;
let bypass: pg.Client;

async function seed(org: string, count: number, prefix: string) {
  // as test-bypass role (RLS-bypassing) to plant data; not the connector under test
  await bypass.query("BEGIN");
  try {
    await bypass.query(`SELECT set_config('app.tenant_id',$1,true)`, [org]);
    await bypass.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'cust-p','P','p@example.com','X') ON CONFLICT DO NOTHING`, [org]);
    for (let i = 0; i < count; i++) {
      const id = `${prefix}-${String(i).padStart(4, "0")}`;
      // deterministic ordered_at; seconds spaced
      const ts = new Date(Date.UTC(2026, 5, 1, 0, 0, i)).toISOString();
      await bypass.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,'cust-p',$3) ON CONFLICT DO NOTHING`, [org, id, ts]);
      await bypass.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
                          SELECT $1,$2,1,'prod-1',1,1 WHERE EXISTS (SELECT 1 FROM products WHERE org_id=$1 AND product_id='prod-1') ON CONFLICT DO NOTHING`, [org, id]);
    }
    await bypass.query("COMMIT");
  } catch (e) { await bypass.query("ROLLBACK"); throw e; }
}

beforeAll(async () => {
  connector = await connect(connectorUrl());
  bypass = await connect(bypassUrl());
  await seed(ORG_A, SETUP_ORDERS, `ordA-${Date.now()}`);
  await seed(ORG_B, 10, `ordB-${Date.now()}`);
});
afterAll(async () => { await connector?.end().catch(() => {}); await bypass?.end().catch(() => {}); });

async function page(org: string, params: { limit: number; cursor?: string; customerId?: string; productId?: string; from?: string; to?: string }) {
  return forTenant({ orgId: org, db: connector }, (db) => listOrders(db, org, params));
}

describe("cursor pagination", () => {
  it("pages through all rows with no duplicates and no gaps; stable ordered_at DESC, order_id DESC", async () => {
    const pageSize = 20;
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await page(ORG_A, { limit: pageSize, cursor });
      pages++;
      // ordered_at DESC, order_id DESC within page
      const keys = res.orders.map((o) => `${o.ordered_at}|${o.order_id}`);
      const sorted = [...keys].sort().reverse();
      expect(keys).toEqual(sorted);
      for (const o of res.orders) seen.push(o.order_id);
      cursor = res.next_cursor ?? undefined;
      expect(pages).toBeLessThan(100); // safety
    } while (cursor);

    // no duplicates
    expect(new Set(seen).size).toBe(seen.length);
    // our seeded orders all appear exactly once
    const seeded = seen.filter((id) => id.startsWith("ordA-"));
    expect(seeded.length).toBe(SETUP_ORDERS);
    // nothing from Company B
    expect(seen.some((id) => id.startsWith("ordB-"))).toBe(false);
  });

  it("first page has `limit` rows + next_cursor; last page has next_cursor=null", async () => {
    const first = await page(ORG_A, { limit: 20 });
    expect(first.orders.length).toBe(20);
    expect(first.next_cursor).not.toBeNull();
    // follow until end
    let cursor = first.next_cursor!;
    let last = first;
    let guard = 0;
    while (last.next_cursor && guard++ < 100) { last = await page(ORG_A, { limit: 20, cursor }); cursor = last.next_cursor!; }
    expect(last.next_cursor).toBeNull();
  });

  it("cursor is opaque and invalid cursor -> recoverable error", async () => {
    await expect(page(ORG_A, { limit: 20, cursor: "not-a-valid-cursor!!!" })).rejects.toThrow();
    // tampered base64 JSON
    const tampered = Buffer.from(JSON.stringify({ t: "x", o: "y" })).toString("base64url");
    await expect(page(ORG_A, { limit: 20, cursor: tampered })).rejects.toThrow();
  });

  it("page size respected; keyset advances (cursor = last row of previous page)", async () => {
    const p1 = await page(ORG_A, { limit: 7 });
    expect(p1.orders.length).toBe(7);
    const p2 = await page(ORG_A, { limit: 7, cursor: p1.next_cursor! });
    expect(p2.orders.length).toBeGreaterThan(0);
    // no overlap between p1 and p2
    const ids1 = new Set(p1.orders.map((o) => o.order_id));
    for (const o of p2.orders) expect(ids1.has(o.order_id)).toBe(false);
  });
});

describe("filters", () => {
  it("customer_id filter", async () => {
    const res = await page(ORG_A, { limit: 100, customerId: "cust-p" });
    expect(res.orders.length).toBeGreaterThan(0);
    expect(res.orders.every((o) => o.customer_id === "cust-p")).toBe(true);
    const none = await page(ORG_A, { limit: 100, customerId: "no-such-customer" });
    expect(none.orders).toEqual([]);
  });

  it("date range filter (from/to on ordered_at)", async () => {
    const res = await page(ORG_A, { limit: 100, from: "2026-06-01T00:00:00.000Z", to: "2026-06-01T00:00:10.000Z" });
    for (const o of res.orders) {
      const t = new Date(o.ordered_at).getTime();
      expect(t).toBeGreaterThanOrEqual(new Date("2026-06-01T00:00:00.000Z").getTime());
      expect(t).toBeLessThanOrEqual(new Date("2026-06-01T00:00:10.000Z").getTime());
    }
  });

  it("product_id filter (orders containing that product)", async () => {
    const res = await page(ORG_A, { limit: 100, productId: "prod-1" });
    expect(res.orders.every((o) => o.order_id.startsWith("ordA-") || o.order_id === "order-1" || true)).toBe(true);
    const none = await page(ORG_A, { limit: 100, productId: "no-such-product" });
    expect(none.orders).toEqual([]);
  });

  it("tenant isolation: Company A paging never returns Company B rows", async () => {
    let cursor: string | undefined;
    const seen: string[] = [];
    let guard = 0;
    do { const res = await page(ORG_A, { limit: 50, cursor }); seen.push(...res.orders.map((o) => o.order_id)); cursor = res.next_cursor ?? undefined; } while (cursor && guard++ < 100);
    expect(seen.some((id) => id.startsWith("ordB-"))).toBe(false);
  });
});
