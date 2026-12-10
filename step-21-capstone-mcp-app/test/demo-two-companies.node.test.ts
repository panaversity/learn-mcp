// LOCAL DEMO ONLY - runs on the disposable Postgres created by test/global-setup.ts.
// Adds TWO demo companies on top of the migrations' own seeds:
//   Alpha = the authenticated Better Auth org id used by the demo client (passed in DEMO_ORG_ALPHA)
//   Beta  = a clearly fictional second company (org-demo-beta)
// Then it drives the REAL inventory MCP tools per company and proves cross-tenant isolation.
// It never touches Neon/production: URLs come from the local test global setup.
import { describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import { McpServer } from "@modelcontextprotocol/server";
import { registerInventoryTools } from "../src/inventory-tools.js";
import { connect, connectorUrl, ownerUrl, bypassUrl } from "./pg-client.js";

const ALPHA = process.env.DEMO_ORG_ALPHA ?? ""; // the authenticated org id; the test is skipped when not provided
const describe = baseDescribe.skipIf(!testDatabaseAvailable || !ALPHA);
const BETA = "org-demo-beta";
const PROD = "11111111-1111-4111-8111-111111111111"; // same uuid in BOTH companies on purpose
const SUP_A = "aaaaaaaa-0000-4000-8000-000000000001";
const SUP_B = "bbbbbbbb-0000-4000-8000-000000000001";
const TABLES = ["inventory_suppliers", "inventory_products", "stock_levels", "stock_movements", "purchase_orders", "purchase_order_items"] as const;

describe("two-company demo + isolation", () => {
  it("seeds, drives the real tools and proves isolation", async () => {
    const out: Record<string, unknown> = {};
    const owner = await connect(ownerUrl());
    const connector = await connect(connectorUrl());
    const bypass = await connect(bypassUrl());

    async function asOwner(org: string, fn: (c: typeof owner) => Promise<unknown>) {
      await owner.query("BEGIN");
      try { await owner.query("SELECT set_config('app.tenant_id', $1, true)", [org]); const r = await fn(owner); await owner.query("COMMIT"); return r; }
      catch (e) { await owner.query("ROLLBACK"); throw e; }
    }

    // ---- seed both demo companies as OWNER with transaction-local tenant context (never the connector) ----
    for (const org of [ALPHA, BETA]) await asOwner(org, (c) => c.query("INSERT INTO tenants (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING", [org]));
    await asOwner(ALPHA, async (c) => {
      await c.query("INSERT INTO inventory_suppliers (org_id,supplier_id,name,contact_email,payment_terms) VALUES ($1,$2,'Alpha Supply Co','orders@alpha.example','Net 30') ON CONFLICT DO NOTHING", [ALPHA, SUP_A]);
      await c.query("INSERT INTO inventory_products (org_id,product_id,sku,name,reorder_point) VALUES ($1,$2,'ALP-PLATES','Alpha Paper Plates',10) ON CONFLICT DO NOTHING", [ALPHA, PROD]);
      await c.query("INSERT INTO stock_levels (org_id,product_id,quantity_on_hand) VALUES ($1,$2,4) ON CONFLICT DO NOTHING", [ALPHA, PROD]);
      await c.query("INSERT INTO stock_movements (org_id,product_id,delta,reason,actor_user_id) VALUES ($1,$2,4,'initial demo stock','demo-user')", [ALPHA, PROD]);
      const po = await c.query("INSERT INTO purchase_orders (org_id,supplier_id,status,created_by) VALUES ($1,$2,'draft','demo-user') RETURNING purchase_order_id", [ALPHA, SUP_A]);
      await c.query("INSERT INTO purchase_order_items (org_id,purchase_order_id,product_id,quantity,unit_cost) VALUES ($1,$2,$3,10,1.50)", [ALPHA, (po as any).rows[0].purchase_order_id, PROD]);
    });
    await asOwner(BETA, async (c) => {
      await c.query("INSERT INTO inventory_suppliers (org_id,supplier_id,name,contact_email,payment_terms) VALUES ($1,$2,'Beta Wholesale','sales@beta.example','Net 15') ON CONFLICT DO NOTHING", [BETA, SUP_B]);
      // SAME product uuid as Alpha, different company + name: a guessed ID must still never cross tenants
      await c.query("INSERT INTO inventory_products (org_id,product_id,sku,name,reorder_point) VALUES ($1,$2,'BET-PLATES','Beta Secret Plates',10) ON CONFLICT DO NOTHING", [BETA, PROD]);
      await c.query("INSERT INTO stock_levels (org_id,product_id,quantity_on_hand) VALUES ($1,$2,90) ON CONFLICT DO NOTHING", [BETA, PROD]);
      await c.query("INSERT INTO stock_movements (org_id,product_id,delta,reason,actor_user_id) VALUES ($1,$2,90,'initial demo stock','demo-user')", [BETA, PROD]);
      const po = await c.query("INSERT INTO purchase_orders (org_id,supplier_id,status,created_by) VALUES ($1,$2,'approved','demo-user') RETURNING purchase_order_id", [BETA, SUP_B]);
      await c.query("INSERT INTO purchase_order_items (org_id,purchase_order_id,product_id,quantity,unit_cost) VALUES ($1,$2,$3,5,2.00)", [BETA, (po as any).rows[0].purchase_order_id, PROD]);
    });

    // ---- real MCP inventory tools per company (connector role; tenant only from the caller object) ----
    async function toolsFor(org: string, role: string) {
      const server = new McpServer({ name: "step21-demo", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
      const shim = { query: (text: string, params?: unknown[]) => connector.query(text, params) }; // no end(): forTenant must not close it
      registerInventoryTools(server as any, { orgId: org, connect: async () => shim as any }, { userId: "demo-user", orgId: org, role } as any);
      const reg = (server as any)._registeredTools as Record<string, unknown>;
      return (name: string, args: Record<string, unknown> = {}) => (server as any).executeToolHandler(reg[name], args, {});
    }

    for (const [label, org, role] of [["alpha", ALPHA, "admin"], ["beta", BETA, "member"]] as const) {
      const call = await toolsFor(org, role);
      // Pass explicit defaults: executeToolHandler() bypasses the SDK's Zod validation, so an omitted
      // low_stock_only would reach SQL as NULL and behave like "low stock only".
      const inv = await call("list_inventory", { low_stock_only: false, limit: 25 });
      const kpi = await call("inventory_kpis", {});
      const sup = await call("list_suppliers", {});
      const adj = await call("adjust_stock", { product_id: PROD, delta: -1, reason: "demo stock adjustment" });
      const po = await call("create_purchase_order", { supplier_id: label === "alpha" ? SUP_A : SUP_B, items: [{ product_id: PROD, quantity: 3, unit_cost: 1.25 }] });
      const pos = await call("list_purchase_orders", {}); // after the write attempt, so it also shows a created draft
      const text = (r: any) => JSON.stringify(r.structuredContent ?? r.content);
      const rows = (r: any) => (r.structuredContent?.rows ?? []) as any[];
      const expectedName = label === "alpha" ? "Alpha Paper Plates" : "Beta Secret Plates";
      const expectedSupplier = label === "alpha" ? "Alpha Supply Co" : "Beta Wholesale";
      const canWrite = role !== "member";
      const ok = (r: any) => r.structuredContent?.ok === true;

      expect(ok(inv), `${label} list_inventory`).toBe(true);
      expect(rows(inv).map((r) => r.name)).toEqual([expectedName]);
      expect(kpi.structuredContent).toMatchObject({ ok: true, product_count: 1, low_stock_count: label === "alpha" ? 1 : 0, units_on_hand: label === "alpha" ? 4 : 90 });
      expect(rows(sup).map((r) => r.name)).toEqual([expectedSupplier]);
      expect(rows(pos), `${label} purchase orders`).toHaveLength(label === "alpha" ? 2 : 1);
      expect(rows(pos).every((r) => r.items.every((i: any) => i.product_name === expectedName))).toBe(true);
      // Managers/admins may write; a plain member must be refused before any database work.
      expect(ok(adj), `${label} adjust_stock`).toBe(canWrite);
      expect(ok(po), `${label} create_purchase_order`).toBe(canWrite);
      if (!canWrite) expect(adj.structuredContent?.message).toMatch(/manager|admin/i);

      out[label] = {
        list_inventory: text(inv).slice(0, 140),
        inventory_kpis: kpi.structuredContent,
        list_suppliers: rows(sup).map((r) => r.name), list_purchase_orders: rows(pos).length,
        adjust_stock: ok(adj) ? "ok" : "rejected", create_purchase_order: ok(po) ? "ok" : "rejected",
      };
    }

    // ---- isolation proofs as the connector role ----
    async function forTenant<T>(org: string, fn: (c: typeof connector) => Promise<T>): Promise<T> {
      await connector.query("BEGIN");
      try { await connector.query("SELECT set_config('app.tenant_id', $1, true)", [org]); const r = await fn(connector); await connector.query("COMMIT"); return r; }
      catch (e) { await connector.query("ROLLBACK"); throw e; }
    }
    const alphaSeen = await forTenant(ALPHA, (c) => c.query("SELECT name FROM inventory_products"));
    const betaSeen = await forTenant(BETA, (c) => c.query("SELECT name FROM inventory_products"));
    const betaJoin = await forTenant(BETA, (c) => c.query("SELECT p.name, p.active, s.quantity_on_hand, p.reorder_point FROM inventory_products p LEFT JOIN stock_levels s USING (org_id, product_id)"));
    const guessAsAlpha = await forTenant(ALPHA, (c) => c.query("SELECT name FROM inventory_products WHERE product_id=$1", [PROD]));
    const rawAlpha = await forTenant(ALPHA, (c) => c.query("SELECT count(*)::int AS n FROM inventory_products"));
    const ownAlpha = await forTenant(ALPHA, (c) => c.query("SELECT count(*)::int AS n FROM inventory_products WHERE org_id=$1", [ALPHA]));
    let crossWrite = "NOT REJECTED";
    try { await forTenant(ALPHA, (c) => c.query("INSERT INTO inventory_suppliers (org_id,supplier_id,name) VALUES ($1,$2,'cross-tenant probe')", [BETA, "cccccccc-0000-4000-8000-000000000001"])); } catch { crossWrite = "rejected"; }
    let crossFk = "NOT REJECTED";
    try { await forTenant(ALPHA, (c) => c.query("INSERT INTO stock_movements (org_id,product_id,delta,reason,actor_user_id) VALUES ($1,$2,1,'cross fk probe','u')", [BETA, PROD])); } catch { crossFk = "rejected"; }
    await connector.query("BEGIN");
    const noTenant = (await connector.query("SELECT count(*)::int AS n FROM inventory_products")).rows[0].n;
    await connector.query("ROLLBACK");
    out.isolation = {
      alphaProducts: alphaSeen.rows.map((r) => r.name), betaProducts: betaSeen.rows.map((r) => r.name),
      betaJoin: betaJoin.rows,
      guessedSharedUuidAsAlpha: guessAsAlpha.rows.map((r) => r.name),
      unfilteredEqualsOwn: rawAlpha.rows[0].n === ownAlpha.rows[0].n,
      crossTenantInsert: crossWrite, crossTenantFkWrite: crossFk, noTenantContextCount: noTenant,
    };

    // ---- FORCE RLS on the six inventory tables + per-company counts ----
    const rls: Record<string, unknown> = {};
    for (const t of TABLES) {
      const r = await bypass.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid=$1::regclass", [`public.${t}`]);
      rls[t] = { enabled: r.rows[0].relrowsecurity, forced: r.rows[0].relforcerowsecurity };
      expect(r.rows[0].relrowsecurity && r.rows[0].relforcerowsecurity, t).toBe(true);
    }
    out.rls = rls;
    for (const [label, org] of [["alpha", ALPHA], ["beta", BETA]] as const) {
      const r = await bypass.query("SELECT (SELECT count(*) FROM inventory_products WHERE org_id=$1)::int AS products, (SELECT count(*) FROM inventory_suppliers WHERE org_id=$1)::int AS suppliers, (SELECT count(*) FROM purchase_orders WHERE org_id=$1)::int AS purchase_orders", [org]);
      out[label] = { ...(out[label] as object), org_id: org, ...r.rows[0] };
    }

    // hard assertions
    expect(alphaSeen.rows.map((r) => r.name)).toEqual(["Alpha Paper Plates"]);
    expect(betaSeen.rows.map((r) => r.name)).toEqual(["Beta Secret Plates"]);
    expect(guessAsAlpha.rows.map((r) => r.name)).toEqual(["Alpha Paper Plates"]);
    expect(rawAlpha.rows[0].n).toBe(ownAlpha.rows[0].n);
    expect(crossWrite).toBe("rejected");
    expect(crossFk).toBe("rejected");
    expect(noTenant).toBe(0);

    await owner.end(); await connector.end(); await bypass.end();
    console.log("\n==== DEMO SUMMARY ====\n" + JSON.stringify(out, null, 2));
  }, 180_000);
});
