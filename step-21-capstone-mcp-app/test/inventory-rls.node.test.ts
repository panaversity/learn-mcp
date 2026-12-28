import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { connect, connectorUrl, bypassUrl } from "./pg-client.js";

const ORG_A = "org-demo";
const ORG_B = "org-other";
const describeDatabase = describe; // already gated by db-vitest's skipIf
const TABLES = ["inventory_suppliers", "inventory_products", "stock_levels", "stock_movements", "purchase_orders", "purchase_order_items"] as const;

let connector: pg.Client;
let bypass: pg.Client;

describeDatabase("inventory database tenant isolation", () => {
  beforeAll(async () => {
    connector = await connect(connectorUrl());
    bypass = await connect(bypassUrl());
  });
  afterAll(async () => {
    await connector?.end().catch(() => {});
    await bypass?.end().catch(() => {});
  });

  it("seeds distinct inventory rows for both companies", async () => {
    const a = await bypass.query("SELECT count(*)::int AS n FROM inventory_products WHERE org_id=$1", [ORG_A]);
    const b = await bypass.query("SELECT count(*)::int AS n FROM inventory_products WHERE org_id=$1", [ORG_B]);
    expect(a.rows[0].n).toBeGreaterThan(0);
    expect(b.rows[0].n).toBeGreaterThan(0);
  });

  it("forces RLS on every inventory table", async () => {
    for (const table of TABLES) {
      const result = await bypass.query(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid=$1::regclass",
        [`public.${table}`],
      );
      expect(result.rows[0]?.relrowsecurity, `${table} RLS`).toBe(true);
      expect(result.rows[0]?.relforcerowsecurity, `${table} FORCE RLS`).toBe(true);
    }
  });

  it("hides guessed company B product IDs and rows from company A", async () => {
    const bProduct = await bypass.query("SELECT product_id FROM inventory_products WHERE org_id=$1 LIMIT 1", [ORG_B]);
    const productId = bProduct.rows[0]?.product_id;
    expect(productId).toBeTruthy();
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      for (const table of TABLES) {
        const foreignRows = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1`, [ORG_B]);
        expect(foreignRows.rows[0].n, table).toBe(0);
      }
      const guessed = await db.query("SELECT count(*)::int AS n FROM inventory_products WHERE product_id=$1", [productId]);
      expect(guessed.rows[0].n).toBe(0);
      const rawCount = await db.query("SELECT count(*)::int AS n FROM inventory_products");
      const ownCount = await db.query("SELECT count(*)::int AS n FROM inventory_products WHERE org_id=$1", [ORG_A]);
      expect(rawCount.rows[0].n).toBe(ownCount.rows[0].n);
    });
  });

  it("rejects writes that claim company B while scoped as company A", async () => {
    const supplierId = crypto.randomUUID();
    await expect(forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      await db.query(
        "INSERT INTO inventory_suppliers (org_id, supplier_id, name) VALUES ($1,$2,$3)",
        [ORG_B, supplierId, `isolation-probe-${supplierId}`],
      );
    })).rejects.toThrow();
    const persisted = await bypass.query("SELECT count(*)::int AS n FROM inventory_suppliers WHERE org_id=$1 AND supplier_id=$2", [ORG_B, supplierId]);
    expect(persisted.rows[0].n).toBe(0);
  });
});
