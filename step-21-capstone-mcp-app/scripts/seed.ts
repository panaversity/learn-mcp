import { applyMigrations } from "./migration-lib.ts";
import { forTenant } from "../src/postgres.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Set DATABASE_URL in the environment file selected by this seed command.");
}

const companies = [
  {
    orgId: "stockroom-demo-a",
    supplier: { id: "sup-a1", name: "Acme Parts Co", email: "orders@acmeparts.test", lead: 5, notes: "Net 30. Damaged goods must be reported within 7 days.", payment_terms: "Net 30 (30 days from invoice)", return_terms: "Report damaged goods within 7 days; 15% restocking fee on other returns" },
    location: { id: "loc-a1", name: "Main Shelf" },
    products: [
      { id: "prod-a1", sku: "A-USB-C-1M", name: "USB-C Cable 1m", category: "Cables", unitCost: 3.5, reorderPoint: 10, description: "1 meter USB-C charging cable, black." },
      { id: "prod-a2", sku: "A-ADAPT-65W", name: "65W USB-C Charger", category: "Power", unitCost: 18.0, reorderPoint: 5, description: "65 watt USB-C wall charger for laptops and phones." }
    ],
    stock: [
      { productId: "prod-a1", onHand: 25 },
      { productId: "prod-a2", onHand: 2 }
    ]
  },
  {
    orgId: "stockroom-demo-b",
    supplier: { id: "sup-b1", name: "North Supply", email: "sales@northsupply.test", lead: 3, notes: "Net 14. Returns accepted within 30 days in original packaging.", payment_terms: "Net 14", return_terms: "30 days in original packaging" },
    location: { id: "loc-b1", name: "Warehouse A" },
    products: [
      { id: "prod-b1", sku: "B-GLOVE-M", name: "Work Gloves Medium", category: "Safety", unitCost: 4.25, reorderPoint: 20, description: "Medium cut-resistant work gloves." },
      { id: "prod-b2", sku: "B-TAPE-CLR", name: "Packing Tape Clear", category: "Shipping", unitCost: 1.1, reorderPoint: 30, description: "Clear packing tape 48mm roll." }
    ],
    stock: [
      { productId: "prod-b1", onHand: 50 },
      { productId: "prod-b2", onHand: 8 }
    ]
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplier: { id: "sup-mb1", name: "Acme Parts Co", email: "orders@acmeparts.test", lead: 5, notes: "Net 30. Damaged goods must be reported within 7 days.", payment_terms: "Net 30 (30 days from invoice)", return_terms: "Report damaged goods within 7 days; 15% restocking fee on other returns" },
    location: { id: "loc-mb1", name: "Main Shelf" },
    products: [
      { id: "prod-mb1", sku: "MB-USB-C-1M", name: "USB-C Cable 1m", category: "Cables", unitCost: 3.5, reorderPoint: 10, description: "1 meter USB-C charging cable, black." },
      { id: "prod-mb2", sku: "MB-ADAPT-65W", name: "65W USB-C Charger", category: "Power", unitCost: 18.0, reorderPoint: 5, description: "65 watt USB-C wall charger for laptops and phones." }
    ],
    stock: [
      { productId: "prod-mb1", onHand: 25 },
      { productId: "prod-mb2", onHand: 2 }
    ]
  }
] as const;

await applyMigrations(databaseUrl, "seed", process.env.CONNECTOR_DB_PASSWORD);

for (const company of companies) {
  await forTenant({ orgId: company.orgId }, databaseUrl, async (client) => {
    await client.query(
      `INSERT INTO public.suppliers (org_id, supplier_id, name, contact_email, lead_time_days, notes, payment_terms, return_terms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (org_id, supplier_id) DO UPDATE SET name=EXCLUDED.name, contact_email=EXCLUDED.contact_email, lead_time_days=EXCLUDED.lead_time_days, notes=EXCLUDED.notes, payment_terms=EXCLUDED.payment_terms, return_terms=EXCLUDED.return_terms`,
      [company.orgId, company.supplier.id, company.supplier.name, company.supplier.email, company.supplier.lead, company.supplier.notes, company.supplier.payment_terms, company.supplier.return_terms]
    );
    await client.query(
      `INSERT INTO public.locations (org_id, location_id, name) VALUES ($1,$2,$3)
       ON CONFLICT (org_id, location_id) DO UPDATE SET name=EXCLUDED.name`,
      [company.orgId, company.location.id, company.location.name]
    );
    for (const product of company.products) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, sku, name, category, supplier_id, unit_cost, reorder_point, description)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (org_id, product_id) DO UPDATE SET sku=EXCLUDED.sku, name=EXCLUDED.name, category=EXCLUDED.category, supplier_id=EXCLUDED.supplier_id, unit_cost=EXCLUDED.unit_cost, reorder_point=EXCLUDED.reorder_point, description=EXCLUDED.description`,
        [company.orgId, product.id, product.sku, product.name, product.category, company.supplier.id, product.unitCost, product.reorderPoint, product.description]
      );
    }
    for (const row of company.stock) {
      await client.query(
        `INSERT INTO public.stock_levels (org_id, product_id, location_id, on_hand, updated_at)
         VALUES ($1,$2,$3,$4, now())
         ON CONFLICT (org_id, product_id, location_id) DO UPDATE SET on_hand=EXCLUDED.on_hand, updated_at=now()`,
        [company.orgId, row.productId, company.location.id, row.onHand]
      );
    }
  });
  console.log(`[seed] Seeded ${company.orgId}`);
}
