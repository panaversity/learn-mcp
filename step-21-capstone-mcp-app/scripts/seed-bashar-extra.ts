import { forTenant } from "../src/postgres.ts";

const ORG_ID = "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp";
const USER_ID = "ZQgVk9UJ1dX0wDGM98hFwDAwtn4ukJl8";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Set DATABASE_URL (run with node --env-file=.dev.vars ...).");
}

const suppliers = [
  {
    id: "sup-mb2",
    name: "BrightVolt Electronics",
    email: "sales@brightvolt.test",
    lead: 4,
    notes: "Net 14. Free freight on orders above 500 USD. Report dead-on-arrival units within 10 days.",
    payment_terms: "Net 14 (14 days from invoice)",
    return_terms: "DOA reported within 10 days; 30 days in sealed retail box; 10% restocking fee on opened non-defective items"
  },
  {
    id: "sup-mb3",
    name: "PackRight Logistics",
    email: "orders@packright.test",
    lead: 7,
    notes: "Net 45. Minimum order 25 rolls or cartons per SKU. 5% pallet discount on 10 or more cartons.",
    payment_terms: "Net 45 (45 days from invoice)",
    return_terms: "Unopened cartons within 45 days; damaged cartons claimed with photo within 5 days; custom tape non-returnable"
  },
  {
    id: "sup-mb4",
    name: "SafeWear Industrial",
    email: "sales@safewear.test",
    lead: 10,
    notes: "Net 30. Minimum order value 250 USD. PPE lead time 10 business days.",
    payment_terms: "Net 30 (30 days from invoice)",
    return_terms: "Unused PPE with tags within 21 days; helmets covered 12 months; 12% restocking fee on sized clothing"
  }
];

const locations = [
  { id: "loc-mb2", name: "Warehouse B - Back Storage" },
  { id: "loc-mb3", name: "Front Counter Display" },
  { id: "loc-mb4", name: "Returns Inspection Bench" }
];

const products = [
  { id: "prod-mb1", sku: "MB-USB-C-1M", name: "USB-C Cable 1m", category: "Cables", supplierId: "sup-mb1", unitCost: 3.5, reorderPoint: 10, reorderQty: 50, description: "1 meter USB-C to USB-C charging cable, black braided nylon, fast charge 3A for phones and tablets." },
  { id: "prod-mb2", sku: "MB-ADAPT-65W", name: "65W USB-C Charger", category: "Power", supplierId: "sup-mb1", unitCost: 18.0, reorderPoint: 5, reorderQty: 30, description: "65 watt USB-C PD wall charger with foldable pins for laptops, tablets and phones." },
  { id: "prod-mb3", sku: "MB-USB-C-2M", name: "USB-C Braided Cable 2m", category: "Cables", supplierId: "sup-mb1", unitCost: 5.2, reorderPoint: 15, reorderQty: 60, description: "2 meter extra-long braided USB-C fast charging cable for desks and counters." },
  { id: "prod-mb4", sku: "MB-ADAPT-USB-A", name: "USB-C to USB-A Adapter", category: "Cables", supplierId: "sup-mb1", unitCost: 2.8, reorderPoint: 20, reorderQty: 100, description: "Compact OTG adapter converting USB-C ports to USB-A for legacy flash drives." },
  { id: "prod-mb5", sku: "MB-GAN-100W", name: "100W GaN Charger", category: "Power", supplierId: "sup-mb2", unitCost: 32.0, reorderPoint: 8, reorderQty: 30, description: "100W Gallium Nitride multi-port USB-C fast wall charger for pro laptops and dual-device charging." },
  { id: "prod-mb6", sku: "MB-CHR-20W", name: "20W Mini Charger", category: "Power", supplierId: "sup-mb2", unitCost: 7.5, reorderPoint: 25, reorderQty: 100, description: "Compact 20W USB-C mini wall charger for phones and earbuds." },
  { id: "prod-mb7", sku: "MB-HDMI-2M", name: "HDMI 2.1 Cable 2m", category: "Cables", supplierId: "sup-mb2", unitCost: 6.4, reorderPoint: 15, reorderQty: 50, description: "Ultra high speed HDMI 2.1 cable 2 meters supporting 4K 120Hz and 8K displays." },
  { id: "prod-mb8", sku: "MB-MOUSE-W", name: "Wireless Mouse", category: "Peripherals", supplierId: "sup-mb2", unitCost: 11.25, reorderPoint: 12, reorderQty: 40, description: "Ergonomic 2.4GHz wireless optical mouse with silent clicks and USB receiver for office workstations." },
  { id: "prod-mb9", sku: "MB-TAPE-CLR", name: "Clear Packing Tape", category: "Packaging", supplierId: "sup-mb3", unitCost: 1.15, reorderPoint: 30, reorderQty: 150, description: "Heavy duty clear packing tape 48mm wide 100m roll for sealing shipping cartons." },
  { id: "prod-mb10", sku: "MB-BOX-M", name: "Kraft Shipping Boxes Medium", category: "Packaging", supplierId: "sup-mb3", unitCost: 0.85, reorderPoint: 50, reorderQty: 200, description: "Medium corrugated kraft cardboard shipping box 30x20x20cm, flat-packed." },
  { id: "prod-mb11", sku: "MB-BUBBLE-50M", name: "Bubble Wrap Roll 50m", category: "Packaging", supplierId: "sup-mb3", unitCost: 14.0, reorderPoint: 10, reorderQty: 30, description: "50 meter protective bubble wrap roll 50cm wide for cushioning fragile items in parcels." },
  { id: "prod-mb12", sku: "MB-LBL-4X6", name: "Thermal Shipping Labels 4x6", category: "Packaging", supplierId: "sup-mb3", unitCost: 9.6, reorderPoint: 20, reorderQty: 60, description: "Direct thermal 4x6 inch shipping labels, 500 labels per stack, fanfold for courier printers." },
  { id: "prod-mb13", sku: "MB-NITRILE-100", name: "Nitrile Gloves Box 100", category: "Safety", supplierId: "sup-mb4", unitCost: 8.4, reorderPoint: 20, reorderQty: 80, description: "Powder-free blue nitrile disposable gloves, box of 100, medium size for handling and inspection." },
  { id: "prod-mb14", sku: "MB-GLOVE-CUT-M", name: "Cut Resistant Gloves Medium", category: "Safety", supplierId: "sup-mb4", unitCost: 4.8, reorderPoint: 25, reorderQty: 100, description: "Level 5 cut-resistant work gloves, medium size, coated grip for warehouse picking and packing." },
  { id: "prod-mb15", sku: "MB-HELMET-WHT", name: "Safety Helmet White", category: "Safety", supplierId: "sup-mb4", unitCost: 16.5, reorderPoint: 10, reorderQty: 40, description: "White ABS hard hat safety helmet with adjustable suspension for loading bay and warehouse staff." },
  { id: "prod-mb16", sku: "MB-GLASS-AF", name: "Anti-Fog Safety Glasses", category: "Safety", supplierId: "sup-mb4", unitCost: 3.9, reorderPoint: 30, reorderQty: 120, description: "Clear anti-fog scratch-resistant safety goggles with wraparound eye protection." }
];

const stockLevels: Array<{ productId: string; locationId: string; onHand: number }> = [
  { productId: "prod-mb1", locationId: "loc-mb1", onHand: 25 },
  { productId: "prod-mb1", locationId: "loc-mb2", onHand: 40 },
  { productId: "prod-mb1", locationId: "loc-mb3", onHand: 12 },
  { productId: "prod-mb2", locationId: "loc-mb1", onHand: 2 },
  { productId: "prod-mb2", locationId: "loc-mb2", onHand: 3 },
  { productId: "prod-mb3", locationId: "loc-mb1", onHand: 90 },
  { productId: "prod-mb3", locationId: "loc-mb2", onHand: 30 },
  { productId: "prod-mb4", locationId: "loc-mb1", onHand: 9 },
  { productId: "prod-mb4", locationId: "loc-mb3", onHand: 3 },
  { productId: "prod-mb5", locationId: "loc-mb1", onHand: 4 },
  { productId: "prod-mb5", locationId: "loc-mb3", onHand: 2 },
  { productId: "prod-mb6", locationId: "loc-mb1", onHand: 60 },
  { productId: "prod-mb6", locationId: "loc-mb3", onHand: 25 },
  { productId: "prod-mb7", locationId: "loc-mb1", onHand: 30 },
  { productId: "prod-mb7", locationId: "loc-mb2", onHand: 14 },
  { productId: "prod-mb8", locationId: "loc-mb1", onHand: 7 },
  { productId: "prod-mb8", locationId: "loc-mb3", onHand: 2 },
  { productId: "prod-mb9", locationId: "loc-mb2", onHand: 12 },
  { productId: "prod-mb9", locationId: "loc-mb4", onHand: 6 },
  { productId: "prod-mb10", locationId: "loc-mb2", onHand: 240 },
  { productId: "prod-mb11", locationId: "loc-mb2", onHand: 28 },
  { productId: "prod-mb12", locationId: "loc-mb2", onHand: 5 },
  { productId: "prod-mb13", locationId: "loc-mb2", onHand: 60 },
  { productId: "prod-mb14", locationId: "loc-mb2", onHand: 3 },
  { productId: "prod-mb15", locationId: "loc-mb2", onHand: 22 },
  { productId: "prod-mb16", locationId: "loc-mb2", onHand: 96 },
  { productId: "prod-mb16", locationId: "loc-mb3", onHand: 10 }
];

const movements: Array<{ id: string; productId: string; locationId: string; delta: number; reason: string; note: string; daysAgo: number }> = [
  { id: "mov_mb_001", productId: "prod-mb1", locationId: "loc-mb1", delta: 50, reason: "receipt", note: "Goods receipt PO-MB-2026-012", daysAgo: 20 },
  { id: "mov_mb_002", productId: "prod-mb1", locationId: "loc-mb1", delta: -25, reason: "sale", note: "Counter order #1042", daysAgo: 12 },
  { id: "mov_mb_003", productId: "prod-mb1", locationId: "loc-mb2", delta: 40, reason: "transfer", note: "Transfer from main shelf to back storage", daysAgo: 8 },
  { id: "mov_mb_004", productId: "prod-mb2", locationId: "loc-mb1", delta: -8, reason: "sale", note: "Bulk laptop charger order #1051", daysAgo: 6 },
  { id: "mov_mb_005", productId: "prod-mb2", locationId: "loc-mb1", delta: 2, reason: "write_off", note: "Damaged pins inspection adjustment", daysAgo: 5 },
  { id: "mov_mb_006", productId: "prod-mb3", locationId: "loc-mb1", delta: 100, reason: "receipt", note: "Goods receipt PO-MB-2026-015", daysAgo: 15 },
  { id: "mov_mb_007", productId: "prod-mb3", locationId: "loc-mb1", delta: -10, reason: "sale", note: "Counter bundle order #1060", daysAgo: 3 },
  { id: "mov_mb_008", productId: "prod-mb4", locationId: "loc-mb1", delta: -6, reason: "sale", note: "Workstation adapters order #1064", daysAgo: 2 },
  { id: "mov_mb_009", productId: "prod-mb5", locationId: "loc-mb1", delta: -4, reason: "sale", note: "Field engineers charger kits #1068", daysAgo: 2 },
  { id: "mov_mb_010", productId: "prod-mb7", locationId: "loc-mb1", delta: 50, reason: "receipt", note: "BrightVolt shipment BV-8821", daysAgo: 9 },
  { id: "mov_mb_011", productId: "prod-mb7", locationId: "loc-mb1", delta: -20, reason: "sale", note: "Meeting room display install #1070", daysAgo: 4 },
  { id: "mov_mb_012", productId: "prod-mb8", locationId: "loc-mb1", delta: -5, reason: "sale", note: "Office desk refresh #1075", daysAgo: 1 },
  { id: "mov_mb_013", productId: "prod-mb9", locationId: "loc-mb2", delta: -18, reason: "sale", note: "Dispatch packing consumption", daysAgo: 2 },
  { id: "mov_mb_014", productId: "prod-mb12", locationId: "loc-mb2", delta: -15, reason: "sale", note: "Courier label rolls used", daysAgo: 1 },
  { id: "mov_mb_015", productId: "prod-mb14", locationId: "loc-mb2", delta: -22, reason: "sale", note: "Warehouse team glove issue", daysAgo: 1 },
  { id: "mov_mb_016", productId: "prod-mb14", locationId: "loc-mb4", delta: 0, reason: "adjustment", note: "Cycle count correction placeholder", daysAgo: 1 },
  { id: "mov_mb_017", productId: "prod-mb10", locationId: "loc-mb2", delta: 200, reason: "receipt", note: "PackRight carton delivery", daysAgo: 7 },
  { id: "mov_mb_018", productId: "prod-mb16", locationId: "loc-mb2", delta: -4, reason: "adjustment", note: "Scratched stock written down at count", daysAgo: 1 }
].filter((m) => m.delta !== 0);

const purchaseOrders = [
  {
    id: "po_mbseed000001",
    number: "PO-MBSEED000001",
    supplierId: "sup-mb3",
    status: "draft",
    lines: [
      { productId: "prod-mb9", quantity: 150, unitCost: 1.15 },
      { productId: "prod-mb12", quantity: 60, unitCost: 9.6 }
    ],
    notes: "Draft reorder for packing tape and thermal labels below reorder point.",
    approvedBy: null,
    daysAgo: 0
  },
  {
    id: "po_mbseed000002",
    number: "PO-MBSEED000002",
    supplierId: "sup-mb4",
    status: "pending_approval",
    lines: [
      { productId: "prod-mb14", quantity: 300, unitCost: 4.8 },
      { productId: "prod-mb13", quantity: 100, unitCost: 8.4 }
    ],
    notes: "Bulk PPE restock ahead of peak season; total exceeds approval threshold of 1000 USD.",
    approvedBy: null,
    daysAgo: 1
  },
  {
    id: "po_mbseed000003",
    number: "PO-MBSEED000003",
    supplierId: "sup-mb1",
    status: "approved",
    lines: [
      { productId: "prod-mb4", quantity: 100, unitCost: 2.8 },
      { productId: "prod-mb1", quantity: 50, unitCost: 3.5 }
    ],
    notes: "Approved restock of USB adapters and 1m USB-C cables.",
    approvedBy: USER_ID,
    daysAgo: 2
  },
  {
    id: "po_mbseed000004",
    number: "PO-MBSEED000004",
    supplierId: "sup-mb2",
    status: "sent",
    lines: [
      { productId: "prod-mb5", quantity: 30, unitCost: 32.0 },
      { productId: "prod-mb8", quantity: 40, unitCost: 11.25 }
    ],
    notes: "Sent to BrightVolt; expected delivery within 4 business days.",
    approvedBy: USER_ID,
    daysAgo: 3
  },
  {
    id: "po_mbseed000005",
    number: "PO-MBSEED000005",
    supplierId: "sup-mb1",
    status: "received",
    lines: [{ productId: "prod-mb2", quantity: 30, unitCost: 18.0 }],
    notes: "Received 65W chargers into Main Shelf last week.",
    approvedBy: USER_ID,
    daysAgo: 7
  },
  {
    id: "po_mbseed000006",
    number: "PO-MBSEED000006",
    supplierId: "sup-mb3",
    status: "cancelled",
    lines: [{ productId: "prod-mb10", quantity: 100, unitCost: 0.85 }],
    notes: "Cancelled: wrong carton size requested.",
    approvedBy: null,
    daysAgo: 10
  }
];

const playbook = [
  "Stockroom Inventory Reorder Playbook (Bashar's company)",
  "- Review low-stock items daily and reorder items at or below their reorder point.",
  "- Prefer PO draft creation first; any PO total above 1,000 USD requires manager/owner approval before sending.",
  "- Cables and power accessories: prioritize Acme Parts Co (Net 30, 5-day lead time) and BrightVolt Electronics (Net 14, 4-day lead time).",
  "- Packaging consumables (tape, cartons, labels, bubble wrap): order from PackRight Logistics in multiples of their MOQ (25 units).",
  "- PPE and safety stock: order from SafeWear Industrial with minimum order value of 250 USD and 10-day lead time.",
  "- Never auto-send or auto-receive a purchase order without explicit user confirmation.",
  "- Supplier returns must follow the supplier return policy passages; cite document and line when answering policy questions."
].join("\n");

await forTenant({ orgId: ORG_ID }, databaseUrl, async (client) => {
  for (const s of suppliers) {
    await client.query(
      `INSERT INTO public.suppliers (org_id, supplier_id, name, contact_email, lead_time_days, notes, payment_terms, return_terms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (org_id, supplier_id) DO UPDATE SET
         name=EXCLUDED.name, contact_email=EXCLUDED.contact_email, lead_time_days=EXCLUDED.lead_time_days,
         notes=EXCLUDED.notes, payment_terms=EXCLUDED.payment_terms, return_terms=EXCLUDED.return_terms`,
      [ORG_ID, s.id, s.name, s.email, s.lead, s.notes, s.payment_terms, s.return_terms]
    );
  }

  for (const l of locations) {
    await client.query(
      `INSERT INTO public.locations (org_id, location_id, name) VALUES ($1,$2,$3)
       ON CONFLICT (org_id, location_id) DO UPDATE SET name=EXCLUDED.name`,
      [ORG_ID, l.id, l.name]
    );
  }

  for (const p of products) {
    await client.query(
      `INSERT INTO public.products (org_id, product_id, sku, name, category, supplier_id, unit_cost, reorder_point, reorder_qty, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (org_id, product_id) DO UPDATE SET
         sku=EXCLUDED.sku, name=EXCLUDED.name, category=EXCLUDED.category, supplier_id=EXCLUDED.supplier_id,
         unit_cost=EXCLUDED.unit_cost, reorder_point=EXCLUDED.reorder_point, reorder_qty=EXCLUDED.reorder_qty,
         description=EXCLUDED.description`,
      [ORG_ID, p.id, p.sku, p.name, p.category, p.supplierId, p.unitCost, p.reorderPoint, p.reorderQty, p.description]
    );
  }

  for (const st of stockLevels) {
    await client.query(
      `INSERT INTO public.stock_levels (org_id, product_id, location_id, on_hand, updated_at)
       VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (org_id, product_id, location_id) DO UPDATE SET on_hand=EXCLUDED.on_hand, updated_at=now()`,
      [ORG_ID, st.productId, st.locationId, st.onHand]
    );
  }

  for (const m of movements) {
    await client.query(
      `INSERT INTO public.stock_movements (org_id, movement_id, product_id, location_id, delta, reason, note, actor_user_id, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - ($9 || ' days')::interval)
       ON CONFLICT (org_id, movement_id) DO NOTHING`,
      [ORG_ID, m.id, m.productId, m.locationId, m.delta, m.reason, m.note, USER_ID, m.daysAgo]
    );
  }

  for (const po of purchaseOrders) {
    const total = po.lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);
    const createdIso = new Date(Date.now() - po.daysAgo * 86_400_000).toISOString();
    const history: Array<{ status: string; at: string; by: string; reason: string }> = [
      { status: "draft", at: createdIso, by: USER_ID, reason: "created (seed)" }
    ];
    if (po.status !== "draft") {
      history.push({ status: po.status === "pending_approval" ? "pending_approval" : "approved", at: createdIso, by: USER_ID, reason: "seed status" });
    }
    if (["sent", "received", "cancelled"].includes(po.status)) {
      history.push({ status: po.status, at: createdIso, by: USER_ID, reason: "seed status" });
    }
    await client.query(
      `INSERT INTO public.purchase_orders
         (org_id, po_id, po_number, supplier_id, status, total_amount, created_by, approved_by, notes, status_history,
          approved_at, sent_at, expected_at, received_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,
          CASE WHEN $5 IN ('approved','sent','received') THEN now() - ($11 || ' days')::interval ELSE NULL END,
          CASE WHEN $5 IN ('sent','received') THEN now() - ($11 || ' days')::interval ELSE NULL END,
          CASE WHEN $5 = 'sent' THEN now() + interval '3 days' ELSE NULL END,
          CASE WHEN $5 = 'received' THEN now() - interval '2 days' ELSE NULL END,
          now() - ($11 || ' days')::interval, now())
       ON CONFLICT (org_id, po_id) DO UPDATE SET
         po_number=EXCLUDED.po_number, supplier_id=EXCLUDED.supplier_id, status=EXCLUDED.status,
         total_amount=EXCLUDED.total_amount, notes=EXCLUDED.notes, status_history=EXCLUDED.status_history`,
      [
        ORG_ID,
        po.id,
        po.number,
        po.supplierId,
        po.status,
        total.toFixed(2),
        USER_ID,
        po.approvedBy,
        po.notes,
        JSON.stringify(history),
        po.daysAgo
      ]
    );
    await client.query(`DELETE FROM public.purchase_order_lines WHERE org_id = $1 AND po_id = $2`, [ORG_ID, po.id]);
    for (const line of po.lines) {
      await client.query(
        `INSERT INTO public.purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
         VALUES ($1,$2,$3,$4,$5)`,
        [ORG_ID, po.id, line.productId, line.quantity, line.unitCost.toFixed(2)]
      );
    }
  }

  await client.query(
    `INSERT INTO public.company_settings (org_id, approval_threshold, timezone, low_stock_policy, updated_at)
     VALUES ($1, 1000.00, 'Asia/Karachi', 'reorder_point', now())
     ON CONFLICT (org_id) DO UPDATE SET
       approval_threshold=EXCLUDED.approval_threshold, timezone=EXCLUDED.timezone,
       low_stock_policy=EXCLUDED.low_stock_policy, updated_at=now()`,
    [ORG_ID]
  );

  await client.query(
    `INSERT INTO public.company_playbook (org_id, content, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (org_id) DO UPDATE SET content=EXCLUDED.content, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [ORG_ID, playbook, USER_ID]
  );

  const summary = await client.query<{ table_name: string; count: string }>(
    `SELECT 'suppliers' AS table_name, count(*)::text AS count FROM public.suppliers WHERE org_id = $1
     UNION ALL SELECT 'locations', count(*)::text FROM public.locations WHERE org_id = $1
     UNION ALL SELECT 'products', count(*)::text FROM public.products WHERE org_id = $1
     UNION ALL SELECT 'stock_levels', count(*)::text FROM public.stock_levels WHERE org_id = $1
     UNION ALL SELECT 'stock_movements', count(*)::text FROM public.stock_movements WHERE org_id = $1
     UNION ALL SELECT 'purchase_orders', count(*)::text FROM public.purchase_orders WHERE org_id = $1
     UNION ALL SELECT 'purchase_order_lines', count(*)::text FROM public.purchase_order_lines WHERE org_id = $1`
    , [ORG_ID]
  );
  console.log("[seed-bashar-extra] counts:", JSON.stringify(summary.rows));
});
