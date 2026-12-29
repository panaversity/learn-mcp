import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant, withPostgresClient } from "../../src/postgres";
import {
  listProducts,
  getProductStock,
  recordStockMovement,
  createPurchaseOrder,
  listPurchaseOrders,
  getPurchaseOrder,
  cancelPurchaseOrder
} from "../../src/inventory-queries";

const companyA = { orgId: "db-test-company-a" };
const companyB = { orgId: "db-test-company-b" };

async function resetCompany(orgId: string): Promise<void> {
  await withPostgresClient(env.HYPERDRIVE.connectionString, async (client) => {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const table of [
      "audit_log",
      "stock_movements",
      "purchase_order_lines",
      "purchase_orders",
      "stock_levels",
      "products",
      "locations",
      "suppliers",
      "company_settings"
    ]) {
      await client.query(`DELETE FROM public.${table} WHERE org_id = $1`, [orgId]);
    }
  });
}

async function seedCompany(orgId: string, sku: string, name: string): Promise<void> {
  await forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    await client.query(
      `INSERT INTO public.suppliers (org_id, supplier_id, name, contact_email, lead_time_days, notes)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (org_id, supplier_id) DO UPDATE SET name=EXCLUDED.name`,
      [orgId, `${orgId}-sup`, `${name} Supplier`, `${orgId}@supplier.test`, 7, "terms"]
    );
    await client.query(
      `INSERT INTO public.locations (org_id, location_id, name) VALUES ($1,$2,$3)
       ON CONFLICT (org_id, location_id) DO UPDATE SET name=EXCLUDED.name`,
      [orgId, `${orgId}-loc`, "Main"]
    );
    await client.query(
      `INSERT INTO public.products (org_id, product_id, sku, name, category, supplier_id, unit_cost, reorder_point, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (org_id, product_id) DO UPDATE SET sku=EXCLUDED.sku, name=EXCLUDED.name`,
      [orgId, `${orgId}-prod`, sku, name, "General", `${orgId}-sup`, 10, 5, `${name} description`]
    );
    await client.query(
      `INSERT INTO public.stock_levels (org_id, product_id, location_id, on_hand, updated_at)
       VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (org_id, product_id, location_id) DO UPDATE SET on_hand=EXCLUDED.on_hand, updated_at=now()`,
      [orgId, `${orgId}-prod`, `${orgId}-loc`, 20]
    );
  });
}

describe("inventory query isolation (live DB)", () => {
  it("keeps products, stock, and purchase orders isolated by company", async () => {
    const connectionString = env.HYPERDRIVE?.connectionString;
    expect(connectionString, "Configure CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars").toBeTruthy();

    await resetCompany(companyA.orgId);
    await resetCompany(companyB.orgId);
    await seedCompany(companyA.orgId, "A-ONLY-1", "Alpha Widget");
    await seedCompany(companyB.orgId, "B-ONLY-1", "Beta Widget");

    const aProducts = await listProducts(companyA, connectionString, { limit: 50, offset: 0 });
    const bProducts = await listProducts(companyB, connectionString, { limit: 50, offset: 0 });
    expect(aProducts.map((p) => p.sku)).toEqual(["A-ONLY-1"]);
    expect(bProducts.map((p) => p.sku)).toEqual(["B-ONLY-1"]);

    const aStock = await getProductStock(companyA, connectionString, `${companyA.orgId}-prod`);
    const bSeesAStock = await getProductStock(companyB, connectionString, `${companyA.orgId}-prod`);
    expect(aStock.product?.name).toBe("Alpha Widget");
    expect(aStock.locations[0]?.on_hand).toBe(20);
    expect(bSeesAStock.product).toBeNull();
    expect(bSeesAStock.locations).toEqual([]);

    const movement = await recordStockMovement(companyA, connectionString, {
      productId: `${companyA.orgId}-prod`,
      locationId: `${companyA.orgId}-loc`,
      delta: -3,
      reason: "sale",
      note: "sold",
      actorUserId: "user-a"
    });
    expect(movement.on_hand).toBe(17);
    const bAfterA = await getProductStock(companyB, connectionString, `${companyB.orgId}-prod`);
    expect(bAfterA.locations[0]?.on_hand).toBe(20);

    const po = await createPurchaseOrder(companyA, connectionString, {
      supplierId: `${companyA.orgId}-sup`,
      createdBy: "user-a",
      lines: [{ productId: `${companyA.orgId}-prod`, quantity: 5, unitCost: 10 }]
    });
    expect(po.status).toBe("draft");

    const aPos = await listPurchaseOrders(companyA, connectionString, { limit: 20, offset: 0 });
    const bPos = await listPurchaseOrders(companyB, connectionString, { limit: 20, offset: 0 });
    expect(aPos.some((row) => row.po_id === po.po_id)).toBe(true);
    expect(bPos.some((row) => row.po_id === po.po_id)).toBe(false);

    const bGetA = await getPurchaseOrder(companyB, connectionString, po.po_id);
    expect(bGetA).toBeNull();

    const cancelled = await cancelPurchaseOrder(companyA, connectionString, { poId: po.po_id });
    expect(cancelled.status).toBe("cancelled");
    await expect(cancelPurchaseOrder(companyB, connectionString, { poId: po.po_id })).rejects.toThrow(
      "Purchase order not found in this company."
    );
  }, 120000);
});
