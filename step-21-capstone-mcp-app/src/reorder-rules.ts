import { forTenant } from "./postgres";
import { z } from "zod";
import { readScope } from "./scopes";
import { safePostgresErrorSummary } from "./postgres";

export type ReorderItem = {
  product_id: string;
  name: string;
  sku: string;
  supplier_id: string;
  supplier_name?: string;
  on_hand: number;
  reorder_point: number;
  suggested_quantity: number;
  unitCost?: string;
};

export type ReorderPolicy = "reorder_point" | "min_max" | "manual";

export interface ReorderRule {
  policy: ReorderPolicy;
  approvalThreshold: number;
}

export interface ReorderItems {
  items: ReorderItem[];
  policy: ReorderPolicy;
  approvalThreshold: number;
}

export interface FindReorderItemsOptions {
  supplierId?: string;
  limit?: number;
}

export async function findReorderItems(
  tenant: { orgId: string },
  databaseUrl: string,
  settingsKv: import("./company-settings").SettingsKv,
  options: FindReorderItemsOptions = {}
): Promise<ReorderItems> {
  const { supplierId, limit: limitParam = 50 } = options;
  const limitNum = Math.min(Math.max(limitParam, 1), 100);

  const settingsResp = await import("./company-settings").then((m) => m.getCompanySettings(
    { orgId: tenant.orgId } as never,
    databaseUrl,
    settingsKv
  ));
  const lowStockPolicy = settingsResp.lowStockPolicy;
  const approvalThreshold = settingsResp.approvalThreshold;

  return forTenant({ orgId: tenant.orgId }, databaseUrl, async (client) => {
    const productsRes = await client.query(`
      SELECT p.product_id, p.name, p.sku, p.supplier_id, p.reorder_point, p.reorder_qty, p.unit_cost
      FROM public.products p
      WHERE p.org_id = $1
    `, [tenant.orgId]);

    const products = productsRes.rows;

    const supplierMap = new Map<string, { name: string; lead_time_days?: number }>();
    if (supplierId) {
      const supRes = await client.query(
        `SELECT supplier_id, name, lead_time_days FROM public.suppliers WHERE org_id = $1 AND supplier_id = $2`,
        [tenant.orgId, supplierId]
      );
      if (supRes.rows?.[0]) {
        supplierMap.set(supRes.rows[0].supplier_id, {
          name: supRes.rows[0].name,
          lead_time_days: supRes.rows[0].lead_time_days
        });
      }
    } else {
      const supRes = await client.query(
        `SELECT supplier_id, name, lead_time_days FROM public.suppliers WHERE org_id = $1`,
        [tenant.orgId]
      );
      supRes.rows?.forEach((r) => supplierMap.set(r.supplier_id, {
        name: r.name,
        lead_time_days: r.lead_time_days
      }));
    }

    const stockRes = await client.query(`
      SELECT product_id, SUM(on_hand) AS total_on_hand
      FROM public.stock_levels
      WHERE org_id = $1
      GROUP BY product_id
    `, [tenant.orgId]);

    const stockMap = new Map<string, number>();
    stockRes.rows?.forEach((r) => stockMap.set(r.product_id, Number(r.total_on_hand)));

    const items: ReorderItem[] = [];
    const seen = new Set<string>();

    for (const product of products) {
      const productId = product.product_id;
      if (seen.has(productId)) continue;
      seen.add(productId);

      const supplierId = product.supplier_id;
      const supplierName = supplierMap.get(supplierId)?.name ?? "";
      const onHand = stockMap.get(productId) ?? 0;
      const reorderPoint = product.reorder_point ?? 0;
      const reorderQty = product.reorder_qty ?? 0;
      const unitCost = product.unit_cost != null ? String(product.unit_cost) : undefined;

      let suggested = 0;
      let policy: ReorderPolicy = "reorder_point";

      if (lowStockPolicy === "manual") {
        suggested = 0;
        policy = "manual";
      } else if (lowStockPolicy === "min_max") {
        if (reorderQty > 0) {
          suggested = reorderQty;
        } else {
          suggested = Math.max(1, reorderPoint * 2 - onHand);
        }
        policy = "min_max";
      } else {
        if (onHand <= reorderPoint && reorderPoint > 0) {
          if (reorderQty > 0) {
            suggested = reorderQty;
          } else {
            suggested = Math.max(1, reorderPoint * 2 - onHand);
          }
        } else {
          suggested = 0;
        }
        policy = "reorder_point";
      }

      if (lowStockPolicy !== "manual" && suggested < 1) suggested = 1;

      items.push({
        product_id: productId,
        name: product.name,
        sku: product.sku ?? "",
        supplier_id: supplierId,
        supplier_name: supplierName,
        on_hand: Math.max(0, onHand),
        reorder_point: reorderPoint,
        suggested_quantity: suggested,
        unitCost
      });
    }

    // Deterministic sort: lowest suggested quantity first, then by supplier_id, then by product_id
    items.sort((a, b) => {
      if (a.suggested_quantity !== b.suggested_quantity) return a.suggested_quantity - b.suggested_quantity;
      if (a.supplier_id !== b.supplier_id) return a.supplier_id.localeCompare(b.supplier_id);
      return a.product_id.localeCompare(b.product_id);
    });

    const capped = limitNum > 0 ? items.slice(0, limitNum) : items;

    return {
      items: capped,
      policy: lowStockPolicy,
      approvalThreshold
    };
  });
}

export async function buildReorderRules(
  tenant: { orgId: string },
  databaseUrl: string,
  settingsKv: import("./company-settings").SettingsKv
): Promise<ReorderRule> {
  const settings = await import("./company-settings").then((m) => m.getCompanySettings(
    { orgId: tenant.orgId } as never,
    databaseUrl,
    settingsKv
  ));
  return {
    policy: settings.lowStockPolicy,
    approvalThreshold: settings.approvalThreshold
  };
}

export { readScope };
