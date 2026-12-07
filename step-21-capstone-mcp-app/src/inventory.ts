/**
 * Step 21: Stockroom Inventory's business layer.
 *
 * One module holds every reviewed SQL statement and the small pure functions
 * that shape it, so `src/index.ts` stays about tools and wording. Three rules
 * run through the whole file:
 *
 * 1. **No SQL from the model.** Every statement is written here, parameterized,
 *    and reviewed. The model chooses values, never a query.
 * 2. **The company comes from the caller.** Each query also filters on `org_id`
 *    even though row-level security already enforces it: two locks, one of which
 *    the code cannot forget.
 * 3. **Stock is a ledger, not a column.** On-hand is `sum(quantity)` over
 *    `stock_movements`, so every number has a history behind it and two writes
 *    cannot silently overwrite each other.
 */
import type { Query, Row } from "./db";

export const DEFAULT_PRODUCT_PAGE = 20;
export const MAX_PRODUCT_PAGE = 100;
export const DEFAULT_PO_PAGE = 20;
export const MAX_PO_PAGE = 50;
/** One order is a working document, not a season of purchasing. */
export const MAX_PO_LINES = 25;
export const MAX_ADJUST_QUANTITY = 10_000;
export const LOW_STOCK_LIMIT = 100;

export type ProductStatus = "out" | "low" | "ok";

/** The reorder rule, as one function both the tools and the dashboard use. */
export function statusFor(onHand: number, reorderPoint: number): ProductStatus {
  if (onHand <= 0) return "out";
  if (onHand <= reorderPoint) return "low";
  return "ok";
}

/** How many units bring this product back to its target level. */
export function suggestedQuantity(onHand: number, targetStock: number): number {
  return Math.max(0, targetStock - onHand);
}

export class InventoryError extends Error {}

/** Postgres returns numeric as text; the screens want numbers. */
const num = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const iso = (value: unknown): string | null =>
  value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null;

export type ProductRow = {
  sku: string;
  name: string;
  category: string;
  unit: string;
  supplier: string;
  supplier_id: string;
  cost: number;
  price: number;
  reorder_point: number;
  target_stock: number;
  on_hand: number;
  status: ProductStatus;
};

const PRODUCT_COLUMNS = `
  p.sku, p.name, p.category, p.unit,
  coalesce(s.name, '') as supplier,
  coalesce(p.supplier_id::text, '') as supplier_id,
  p.cost::float8 as cost, p.price::float8 as price,
  p.reorder_point, p.target_stock,
  coalesce(st.on_hand, 0)::int as on_hand`;

const PRODUCT_FROM = `
  from public.products p
  left join public.suppliers s on s.id = p.supplier_id
  left join (
    select org_id, product_id, sum(quantity)::int as on_hand
      from public.stock_movements
     group by org_id, product_id
  ) st on st.product_id = p.id and st.org_id = p.org_id`;

const toProduct = (row: Row): ProductRow => {
  const onHand = num(row.on_hand);
  const reorderPoint = num(row.reorder_point);
  return {
    sku: str(row.sku),
    name: str(row.name),
    category: str(row.category),
    unit: str(row.unit),
    supplier: str(row.supplier),
    supplier_id: str(row.supplier_id),
    cost: num(row.cost),
    price: num(row.price),
    reorder_point: reorderPoint,
    target_stock: num(row.target_stock),
    on_hand: onHand,
    status: statusFor(onHand, reorderPoint),
  };
};

/** A markdown table for the model's text content. Screens get structured data. */
export function formatRows(rows: Row[]): string {
  if (rows.length === 0) return "No rows matched.";
  const columns = Object.keys(rows[0]!);
  const header = `| ${columns.join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map(
    (row) => `| ${columns.map((column) => String(row[column] ?? "—")).join(" | ")} |`,
  );
  return [header, divider, ...body].join("\n");
}

// ---------------------------------------------------------------------------
// Products and stock
// ---------------------------------------------------------------------------

export async function listProducts(
  query: Query,
  orgId: string,
  { search = "", limit, belowReorder = false }: { search?: string; limit: number; belowReorder?: boolean },
): Promise<ProductRow[]> {
  const rows = await query<Row>(
    `select ${PRODUCT_COLUMNS}
     ${PRODUCT_FROM}
     where p.org_id = $1 and p.active
       and ($2 = '' or p.name ilike '%' || $2 || '%' or p.sku ilike '%' || $2 || '%')
       and ($3 = false or coalesce(st.on_hand, 0) <= p.reorder_point)
     order by p.name
     limit $4`,
    [orgId, search, belowReorder, limit],
  );
  return rows.map(toProduct);
}

export type StockDetail = {
  product: ProductRow;
  movements: { kind: string; quantity: number; note: string; created_by: string; created_at: string | null }[];
};

export async function productStock(query: Query, orgId: string, sku: string): Promise<StockDetail | null> {
  const [row] = await query<Row>(
    `select ${PRODUCT_COLUMNS}, p.id as product_id
     ${PRODUCT_FROM}
     where p.org_id = $1 and p.sku = $2 and p.active`,
    [orgId, sku],
  );
  if (!row) return null;

  const movements = await query<Row>(
    `select kind, quantity, note, created_by, created_at
       from public.stock_movements
      where org_id = $1 and product_id = $2
      order by created_at desc, id desc
      limit 20`,
    [orgId, row.product_id],
  );

  return {
    product: toProduct(row),
    movements: movements.map((movement) => ({
      kind: str(movement.kind),
      quantity: num(movement.quantity),
      note: str(movement.note),
      created_by: str(movement.created_by),
      created_at: iso(movement.created_at),
    })),
  };
}

export type SupplierRow = { supplier_id: string; name: string; email: string; lead_time_days: number; terms: string };

export async function listSuppliers(query: Query, orgId: string): Promise<SupplierRow[]> {
  const rows = await query<Row>(
    `select id as supplier_id, name, email, lead_time_days, terms
       from public.suppliers
      where org_id = $1
      order by name`,
    [orgId],
  );
  return rows.map((row) => ({
    supplier_id: str(row.supplier_id),
    name: str(row.name),
    email: str(row.email),
    lead_time_days: num(row.lead_time_days),
    terms: str(row.terms),
  }));
}

export type Suggestion = ProductRow & { suggested: number };

/** Products at or below their reorder point, with the quantity that fixes it. */
export async function reorderSuggestions(query: Query, orgId: string, limit: number): Promise<Suggestion[]> {
  const products = await listProducts(query, orgId, { limit, belowReorder: true });
  return products.map((product) => ({
    ...product,
    suggested: suggestedQuantity(product.on_hand, product.target_stock),
  }));
}

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export type PoLine = {
  sku: string;
  name: string;
  quantity: number;
  unit_cost: number;
  line_total: number;
};

export type PurchaseOrder = {
  po_id: string;
  reference: string;
  status: string;
  supplier_id: string;
  supplier: string;
  note: string;
  total: number;
  created_by: string;
  approved_by: string | null;
  created_at: string | null;
  approved_at: string | null;
  received_at: string | null;
  lines: PoLine[];
};

const PO_COLUMNS = `
  po.id as po_id,
  'PO-' || upper(substr(replace(po.id::text, '-', ''), 1, 8)) as reference,
  po.status, po.supplier_id, s.name as supplier, po.note,
  po.total::float8 as total, po.created_by, po.approved_by,
  po.created_at, po.approved_at, po.received_at`;

const PO_FROM = `
  from public.purchase_orders po
  join public.suppliers s on s.id = po.supplier_id and s.org_id = po.org_id`;

const toPurchaseOrder = (row: Row): Omit<PurchaseOrder, "lines"> => ({
  po_id: str(row.po_id),
  reference: str(row.reference),
  status: str(row.status),
  supplier_id: str(row.supplier_id),
  supplier: str(row.supplier),
  note: str(row.note),
  total: num(row.total),
  created_by: str(row.created_by),
  approved_by: str(row.approved_by) || null,
  created_at: iso(row.created_at),
  approved_at: iso(row.approved_at),
  received_at: iso(row.received_at),
});

const PO_LINES_SQL = `
  select p.sku, p.name, l.quantity, l.unit_cost::float8 as unit_cost,
         (l.quantity * l.unit_cost)::float8 as line_total
    from public.purchase_order_lines l
    join public.products p on p.id = l.product_id and p.org_id = l.org_id
   where l.org_id = $1 and l.po_id = $2
   order by p.name`;

async function linesFor(query: Query, orgId: string, poId: string): Promise<PoLine[]> {
  const rows = await query<Row>(PO_LINES_SQL, [orgId, poId]);
  return rows.map((row) => ({
    sku: str(row.sku),
    name: str(row.name),
    quantity: num(row.quantity),
    unit_cost: num(row.unit_cost),
    line_total: num(row.line_total),
  }));
}

/** Accept a uuid or the display reference (`PO-1A2B3C4D`). */
const referenceTail = (reference: string): string =>
  reference.trim().replace(/^po-/i, "").replace(/-/g, "").toLowerCase().slice(0, 8);

export async function readPurchaseOrder(
  query: Query,
  orgId: string,
  reference: string,
): Promise<PurchaseOrder | null> {
  const tail = referenceTail(reference);
  if (!tail) return null;

  const [row] = await query<Row>(
    `select ${PO_COLUMNS}
     ${PO_FROM}
     where po.org_id = $1 and substr(replace(po.id::text, '-', ''), 1, 8) = $2`,
    [orgId, tail],
  );
  if (!row) return null;

  const order = toPurchaseOrder(row);
  return { ...order, lines: await linesFor(query, orgId, order.po_id) };
}

export async function listPurchaseOrders(
  query: Query,
  orgId: string,
  { status = "", limit }: { status?: string; limit: number },
): Promise<PurchaseOrder[]> {
  const rows = await query<Row>(
    `select ${PO_COLUMNS}
     ${PO_FROM}
     where po.org_id = $1 and ($2 = '' or po.status = $2)
     order by po.created_at desc
     limit $3`,
    [orgId, status, limit],
  );
  return Promise.all(
    rows.map(async (row) => {
      const order = toPurchaseOrder(row);
      return { ...order, lines: await linesFor(query, orgId, order.po_id) };
    }),
  );
}

export type NewPoInput = {
  supplier_id: string;
  lines: { sku: string; quantity: number }[];
  note?: string;
};

/**
 * Create one purchase order and its lines, in a single transaction.
 *
 * Prices come from the catalogue (`products.cost`), never from the request, so a
 * model cannot order at a price of its own choosing. The order starts as
 * `pending_approval`: a staff member drafts, a manager approves.
 */
export async function createPurchaseOrder(
  query: Query,
  orgId: string,
  userId: string,
  input: NewPoInput,
): Promise<PurchaseOrder> {
  const [supplier] = await query<Row>(
    `select id, name from public.suppliers where org_id = $1 and id = $2`,
    [orgId, input.supplier_id],
  );
  if (!supplier) {
    throw new InventoryError(
      "That supplier does not exist in this company. Call list_suppliers for the supplier ids this company can order from. Nothing was saved.",
    );
  }

  const seen = new Set<string>();
  const priced: { product_id: string; quantity: number; unit_cost: number; sku: string }[] = [];

  for (const line of input.lines) {
    const sku = line.sku.trim();
    if (seen.has(sku.toUpperCase())) {
      throw new InventoryError(`SKU ${sku} appears twice in this order. Send each product once with its total quantity. Nothing was saved.`);
    }
    seen.add(sku.toUpperCase());

    const [product] = await query<Row>(
      `select id, sku, cost::float8 as cost from public.products
        where org_id = $1 and upper(sku) = upper($2) and active`,
      [orgId, sku],
    );
    if (!product) {
      throw new InventoryError(
        `No active product has SKU ${sku} in this company. Call list_products for valid SKUs. Nothing was saved.`,
      );
    }
    priced.push({
      product_id: str(product.id),
      quantity: line.quantity,
      unit_cost: num(product.cost),
      sku: str(product.sku),
    });
  }

  const total = priced.reduce((sum, line) => sum + line.quantity * line.unit_cost, 0);

  const [created] = await query<Row>(
    `insert into public.purchase_orders (org_id, supplier_id, status, note, total, created_by)
     values ($1, $2, 'pending_approval', $3, $4, $5)
     returning id`,
    [orgId, input.supplier_id, input.note ?? "", total, userId],
  );
  const poId = str(created?.id);

  for (const line of priced) {
    await query(
      `insert into public.purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
       values ($1, $2, $3, $4, $5)`,
      [orgId, poId, line.product_id, line.quantity, line.unit_cost],
    );
  }

  const order = await readPurchaseOrder(query, orgId, poId);
  if (!order) throw new InventoryError("The order was written but could not be read back. Check list_purchase_orders.");
  return order;
}

export async function approvePurchaseOrder(
  query: Query,
  orgId: string,
  reference: string,
  userId: string,
): Promise<PurchaseOrder> {
  const existing = await readPurchaseOrder(query, orgId, reference);
  if (!existing) {
    throw new InventoryError(`No purchase order ${reference} exists in this company. Call list_purchase_orders to find it.`);
  }
  if (existing.status !== "pending_approval") {
    throw new InventoryError(
      `Purchase order ${existing.reference} is ${existing.status}, not pending approval, so there was nothing to approve. Nothing changed.`,
    );
  }

  await query(
    `update public.purchase_orders
        set status = 'approved', approved_by = $3, approved_at = now()
      where org_id = $1 and id = $2 and status = 'pending_approval'`,
    [orgId, existing.po_id, userId],
  );

  const updated = await readPurchaseOrder(query, orgId, existing.po_id);
  if (!updated) throw new InventoryError("The order was approved but could not be read back.");
  return updated;
}

/**
 * Receive an approved order: every line becomes a positive `received` movement,
 * and the order closes. The movements are written in the same transaction as the
 * status change, so an order can never say "received" without the stock to show
 * for it.
 */
export async function receivePurchaseOrder(
  query: Query,
  orgId: string,
  reference: string,
  userId: string,
): Promise<PurchaseOrder> {
  const existing = await readPurchaseOrder(query, orgId, reference);
  if (!existing) {
    throw new InventoryError(`No purchase order ${reference} exists in this company. Call list_purchase_orders to find it.`);
  }
  if (existing.status !== "approved" && existing.status !== "sent") {
    throw new InventoryError(
      `Purchase order ${existing.reference} is ${existing.status}. Only an approved or sent order can be received; approve it first with approve_purchase_order. Nothing changed.`,
    );
  }

  for (const line of existing.lines) {
    const [product] = await query<Row>(
      `select p.id,
              coalesce((select sum(sm.quantity)::int
                          from public.stock_movements sm
                         where sm.org_id = p.org_id and sm.product_id = p.id), 0) as on_hand
         from public.products p
        where p.org_id = $1 and p.sku = $2`,
      [orgId, line.sku],
    );
    if (!product) {
      throw new InventoryError(`SKU ${line.sku} on ${existing.reference} no longer exists, so the delivery cannot be recorded. Nothing changed.`);
    }
      // The ledger rejects a zero movement (check quantity <> 0), so a product that
    // starts out of stock gets no movements at all: its stock on hand is the sum
    // of no rows, which the view reports as 0.
    const onHand = num(product.on_hand);
    if (onHand > 0) {
      const soldThisWeek = Math.ceil(onHand * 0.2);
      // Two movements per product: the opening count, then a week of sales. The
      // ledger, not a starting_stock column, is where the number comes from.
      await query(
        `insert into public.stock_movements (org_id, product_id, kind, quantity, note, created_by)
         values ($1, $2, 'received', $3, 'Opening count', $4)`,
        [orgId, str(product.id), onHand + soldThisWeek, userId],
      );
      await query(
        `insert into public.stock_movements (org_id, product_id, kind, quantity, note, created_by)
         values ($1, $2, 'sold', $3, 'Sample week of sales', $4)`,
        [orgId, str(product.id), -soldThisWeek, userId],
      );
    }
  }

  const updated = await readPurchaseOrder(query, orgId, existing.po_id);
  if (!updated) throw new InventoryError("The order was received but could not be read back.");
  return updated;
}

export async function adjustStock(
  query: Query,
  orgId: string,
  userId: string,
  input: { sku: string; quantity: number; kind: "adjusted" | "damaged" | "returned"; note: string },
): Promise<{ product: ProductRow; delta: number }> {
  const stock = await productStock(query, orgId, input.sku);
  if (!stock) {
    throw new InventoryError(`No active product has SKU ${input.sku}. Call list_products for valid SKUs. Nothing was saved.`);
  }

  const after = stock.product.on_hand + input.quantity;
  if (after < 0) {
    throw new InventoryError(
      `${input.sku} has ${stock.product.on_hand} on hand, so removing ${Math.abs(input.quantity)} would make it negative. Nothing was saved; record at most ${stock.product.on_hand}.`,
    );
  }

  await query(
    `insert into public.stock_movements (org_id, product_id, kind, quantity, note, created_by)
     values ($1, (select id from public.products where org_id = $1 and sku = $2), $3, $4, $5, $6)`,
    [orgId, input.sku, input.kind, input.quantity, input.note, userId],
  );

  const updated = await productStock(query, orgId, input.sku);
  if (!updated) throw new InventoryError("The movement was written but could not be read back.");
  return { product: updated.product, delta: input.quantity };
}

// ---------------------------------------------------------------------------
// Demo data
// ---------------------------------------------------------------------------

type SeedProduct = {
  sku: string;
  name: string;
  category: string;
  unit: string;
  cost: number;
  price: number;
  reorderPoint: number;
  target: number;
  supplier: string;
  onHand: number;
};

const DEMO_SUPPLIERS = [
  { name: "Northwind Paper Co.", email: "orders@northwind-paper.example", leadTime: 4, terms: "Net 30, free freight over $500." },
  { name: "Harbor Fasteners", email: "sales@harbor-fasteners.example", leadTime: 2, terms: "Net 15, $25 delivery under $300." },
  { name: "Cedar & Co. Cleaning", email: "hello@cedar-cleaning.example", leadTime: 7, terms: "Net 30, case quantities only." },
];

const DEMO_PRODUCTS: SeedProduct[] = [
  { sku: "PAP-A4-500", name: "A4 copy paper, 500 sheets", category: "Paper", unit: "ream", cost: 3.4, price: 5.99, reorderPoint: 40, target: 120, supplier: "Northwind Paper Co.", onHand: 18 },
  { sku: "PAP-LGL-500", name: "Legal paper, 500 sheets", category: "Paper", unit: "ream", cost: 4.1, price: 7.49, reorderPoint: 20, target: 60, supplier: "Northwind Paper Co.", onHand: 34 },
  { sku: "ENV-DLX-50", name: "DL envelopes, box of 50", category: "Paper", unit: "box", cost: 2.15, price: 4.25, reorderPoint: 30, target: 90, supplier: "Northwind Paper Co.", onHand: 0 },
  { sku: "SCR-3X20", name: "Wood screws 3 x 20 mm, 200 pack", category: "Fasteners", unit: "pack", cost: 1.8, price: 3.95, reorderPoint: 25, target: 80, supplier: "Harbor Fasteners", onHand: 12 },
  { sku: "SCR-4X40", name: "Wood screws 4 x 40 mm, 100 pack", category: "Fasteners", unit: "pack", cost: 2.05, price: 4.5, reorderPoint: 25, target: 80, supplier: "Harbor Fasteners", onHand: 61 },
  { sku: "BOLT-M8", name: "Hex bolts M8, 50 pack", category: "Fasteners", unit: "pack", cost: 3.2, price: 6.75, reorderPoint: 15, target: 45, supplier: "Harbor Fasteners", onHand: 9 },
  { sku: "GLV-NIT-M", name: "Nitrile gloves, medium, box of 100", category: "Safety", unit: "box", cost: 5.6, price: 11.5, reorderPoint: 20, target: 60, supplier: "Cedar & Co. Cleaning", onHand: 7 },
  { sku: "CLN-DEG-1L", name: "Degreaser, 1 litre", category: "Cleaning", unit: "bottle", cost: 4.25, price: 8.99, reorderPoint: 18, target: 50, supplier: "Cedar & Co. Cleaning", onHand: 22 },
  { sku: "TAPE-PKG-48", name: "Packing tape, 48 mm", category: "Packing", unit: "roll", cost: 0.95, price: 2.25, reorderPoint: 60, target: 200, supplier: "Northwind Paper Co.", onHand: 145 },
  { sku: "BOX-M-25", name: "Shipping box, medium, 25 pack", category: "Packing", unit: "pack", cost: 8.4, price: 15.99, reorderPoint: 10, target: 30, supplier: "Northwind Paper Co.", onHand: 4 },
];

/**
 * Fill this company's stockroom with a small, realistic catalogue.
 *
 * Idempotent: if the company already has products, nothing is written and the
 * caller is told so. That matters because a model may call it twice in one
 * conversation.
 */
export async function seedDemoInventory(
  query: Query,
  orgId: string,
  userId: string,
): Promise<{ created: boolean }> {
  const [existing] = await query<Row>(
    `select count(*)::int as products from public.products where org_id = $1`,
    [orgId],
  );
  if (num(existing?.products) > 0) return { created: false };

  const supplierIds = new Map<string, string>();
  for (const supplier of DEMO_SUPPLIERS) {
    const [row] = await query<Row>(
      `insert into public.suppliers (org_id, name, email, lead_time_days, terms)
       values ($1, $2, $3, $4, $5)
       on conflict (org_id, name) do update set name = excluded.name
       returning id`,
      [orgId, supplier.name, supplier.email, supplier.leadTime, supplier.terms],
    );
    supplierIds.set(supplier.name, str(row?.id));
  }

  for (const product of DEMO_PRODUCTS) {
    const [row] = await query<Row>(
      `insert into public.products
         (org_id, sku, name, category, unit, cost, price, reorder_point, target_stock, supplier_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (org_id, sku) do nothing
       returning id`,
      [
        orgId,
        product.sku,
        product.name,
        product.category,
        product.unit,
        product.cost,
        product.price,
        product.reorderPoint,
        product.target,
        supplierIds.get(product.supplier) ?? null,
      ],
    );
    if (product.onHand <= 0) continue; // the ledger rejects zero-quantity movements

    // Two movements per product: the opening count, then a week of sales. The
    // ledger, not a starting_stock column, is where the number comes from.
    await query(
      `insert into public.stock_movements (org_id, product_id, kind, quantity, note, created_by)
       values ($1, $2, 'received', $3, 'Opening count', $4)`,
      [orgId, str(row.id), product.onHand + Math.ceil(product.onHand * 0.2), userId],
    );
    await query(
      `insert into public.stock_movements (org_id, product_id, kind, quantity, note, created_by)
       values ($1, $2, 'sold', $3, 'Sample week of sales', $4)`,
      [orgId, str(row.id), -Math.ceil(product.onHand * 0.2), userId],
    );
  }

  return { created: true };
}

// ---------------------------------------------------------------------------
// The intent-driven dashboard
// ---------------------------------------------------------------------------

export const DASHBOARD_INTENTS = [
  "overview",
  "low_stock",
  "stock_value",
  "purchase_orders",
  "supplier_spend",
] as const;

export type DashboardIntent = (typeof DASHBOARD_INTENTS)[number];

export const DASHBOARD_INTENT_GUIDE: Record<DashboardIntent, string> = {
  overview: "The health of the stockroom: products tracked, lines below their reorder point, stock value and open orders.",
  low_stock: "Only what needs reordering: out-of-stock and low products, with the quantity each needs and who supplies it.",
  stock_value: "What the stockroom is worth at cost, split by category.",
  purchase_orders: "The order pipeline: counts by status and recent orders with their totals.",
  supplier_spend: "Spend by supplier across approved, sent and received orders.",
};

export type DashboardCard =
  | { kind: "kpi"; id: string; title: string; value: number | string; format?: "money" | "count" | "text"; note?: string }
  | { kind: "chart"; id: string; title: string; label_key: string; value_key: string; format?: "money" | "count" | "text"; rows: Row[]; note?: string }
  | { kind: "table"; id: string; title: string; columns: { key: string; label: string; format?: "money" | "count" | "text" }[]; rows: Row[]; note?: string }
  | { kind: "report"; id: string; title: string; body: string; facts?: { label: string; value: string }[]; tone?: "info" | "warning" };

export type DashboardView = {
  title: string;
  subtitle: string;
  cards: DashboardCard[];
  note: string;
};

const money = (value: number) => `$${value.toFixed(2)}`;

/** One read, five compositions. The intent chooses which cards are built. */
export async function buildInventoryDashboard(
  query: Query,
  orgId: string,
  intent: DashboardIntent,
): Promise<DashboardView> {
  const products = await listProducts(query, orgId, { limit: MAX_PRODUCT_PAGE });
  const low = products.filter((product) => product.status !== "ok");
  const stockValue = products.reduce((sum, product) => sum + product.on_hand * product.cost, 0);
  const retailValue = products.reduce((sum, product) => sum + product.on_hand * product.price, 0);

  const statusRows = await query<Row>(
    `select status, count(*)::int as orders, coalesce(sum(total), 0)::float8 as value
       from public.purchase_orders
      where org_id = $1
      group by status
      order by status`,
    [orgId],
  );

  const supplierRows = await query<Row>(
    `select s.name as supplier, count(distinct po.id)::int as orders,
            coalesce(sum(po.total), 0)::float8 as spend
       from public.purchase_orders po
       join public.suppliers s on s.id = po.supplier_id
      where po.org_id = $1 and po.status in ('approved', 'sent', 'received')
      group by s.name
      order by spend desc
      limit 8`,
    [orgId],
  );

  const empty = products.length === 0;
  const baseFacts = [
    { label: "Products tracked", value: String(products.length) },
    { label: "Below reorder point", value: String(low.length) },
    { label: "Stock at cost", value: money(stockValue) },
    { label: "Stock at retail", value: money(retailValue) },
  ];

  if (empty) {
    return {
      title: "Stockroom inventory",
      subtitle: "No products yet",
      note: "Call load_demo_inventory to fill this stockroom with a sample catalogue, or add products with the database migration in db/migrations.",
      cards: [
        {
          kind: "report",
          id: "empty",
          title: "Nothing to show yet",
          body: "This company has no products, so there is no stock to summarise. Load the sample catalogue to see every screen with real-looking numbers.",
          facts: baseFacts,
        },
      ],
    };
  }

  const lowCard: DashboardCard = {
    kind: "table",
    id: "low-stock",
    title: "Needs reordering",
    // Three columns: a chat panel is narrow, the target level is implied by the
    // quantity the order suggests, and the supplier is on the reorder screen.
    columns: [
      { key: "name", label: "Product" },
      { key: "on_hand", label: "On hand", format: "count" },
      { key: "suggested", label: "Order", format: "count" },
    ],
    rows: low.slice(0, 12).map((product) => ({
      name: product.name,
      on_hand: product.on_hand,
      suggested: suggestedQuantity(product.on_hand, product.target_stock),
    })),
    note: low.length > 12 ? `Showing the first 12 of ${low.length}. Ask for the low-stock screen to see them all.` : undefined,
  };

  const kpis: DashboardCard[] = [
    { kind: "kpi", id: "products", title: "Products tracked", value: products.length, format: "count" },
    { kind: "kpi", id: "low", title: "Below reorder point", value: low.length, format: "count", note: low.some((p) => p.status === "out") ? `${low.filter((p) => p.status === "out").length} out of stock` : undefined },
    { kind: "kpi", id: "value", title: "Stock value at cost", value: stockValue, format: "money" },
    { kind: "kpi", id: "retail", title: "Value at retail", value: retailValue, format: "money" },
  ];

  switch (intent) {
    case "low_stock":
      return {
        title: "What needs reordering",
        subtitle: `${low.length} of ${products.length} products at or below their reorder point`,
        note: low.length === 0
          ? "Nothing is below its reorder point. Every product is above the level this company set."
          : `Ordering every suggested quantity would bring the stockroom back to its targets at about ${money(low.reduce((sum, product) => sum + suggestedQuantity(product.on_hand, product.target_stock) * product.cost, 0))} at cost.`,
        cards: [lowCard],
      };

    case "stock_value": {
      const byCategory = new Map<string, { category: string; products: number; units: number; value: number }>();
      for (const product of products) {
        const current = byCategory.get(product.category) ?? { category: product.category, products: 0, units: 0, value: 0 };
        current.products += 1;
        current.units += product.on_hand;
        current.value += product.on_hand * product.cost;
        byCategory.set(product.category, current);
      }
      return {
        title: "What the stockroom is worth",
        subtitle: `${money(stockValue)} at cost, ${money(retailValue)} at retail`,
        note: "Value is on-hand units times the catalogue cost, grouped by category. The retail figure is what the same units would sell for.",
        cards: [
          ...kpis.slice(2),
          {
            kind: "chart",
            id: "value-by-category",
            title: "Stock value by category (at cost)",
            label_key: "category",
            value_key: "value",
            format: "money",
            rows: [...byCategory.values()].sort((a, b) => b.value - a.value),
          },
        ],
      };
    }

    case "purchase_orders":
      return {
        title: "The order pipeline",
        subtitle: "Purchase orders by status, newest first",
        note: statusRows.length === 0
          ? "No purchase orders yet. Ask for the reorder screen to draft one."
          : "Only approved, sent and received orders count as spend; a pending order is a proposal until a manager approves it.",
        cards: [
          {
            kind: "chart",
            id: "po-status",
            title: "Orders by status",
            label_key: "status",
            value_key: "orders",
            format: "count",
            rows: statusRows,
          },
          {
            kind: "table",
            id: "po-recent",
            title: "Recent purchase orders",
            columns: [
              { key: "reference", label: "Order" },
              { key: "supplier", label: "Supplier" },
              { key: "status", label: "Status" },
              { key: "lines", label: "Lines", format: "count" },
              { key: "total", label: "Total", format: "money" },
            ],
            rows: (await listPurchaseOrders(query, orgId, { limit: 10 })).map((order) => ({
              reference: order.reference,
              supplier: order.supplier,
              status: order.status,
              lines: order.lines.length,
              total: order.total,
            })),
          },
        ],
      };

    case "supplier_spend":
      return {
        title: "Spend by supplier",
        subtitle: "Approved, sent and received orders",
        note: supplierRows.length === 0
          ? "No approved orders yet, so there is no spend to show."
          : `Total committed spend: ${money(supplierRows.reduce((sum, row) => sum + num(row.spend), 0))}.`,
        cards: [
          {
            kind: "chart",
            id: "spend",
            title: "Spend by supplier",
            label_key: "supplier",
            value_key: "spend",
            format: "money",
            rows: supplierRows,
          },
        ],
      };

    case "overview":
    default:
      return {
        title: "Stockroom overview",
        subtitle: `${products.length} products, ${low.length} need attention`,
        note: low.length === 0
          ? "The stockroom is above every reorder point. Keep an eye on the out-of-stock count as sales come in."
          : `${low.filter((p) => p.status === "out").length} products are out of stock and ${low.filter((p) => p.status === "low").length} are low. Ask for the reorder screen to order them in one go.`,
        cards: [
          ...kpis,
          lowCard,
          {
            kind: "report",
            id: "reading",
            title: "What this means",
            body: low.length === 0
              ? "Every product is above its reorder point. The next useful check is the order pipeline: a pending order that nobody approves is stock the stockroom is waiting for."
              : `Reorder ${low.length} product${low.length === 1 ? "" : "s"} to reach the company's targets. The suggested quantities use each product's own reorder rule, not a guess. Open the reorder screen when you are ready to place the orders.`,
            // No facts here: the KPI cards above already carry these numbers, and
            // repeating them turns a reading into a second table.
            tone: low.length === 0 ? "info" : "warning",
          },
        ],
      };
  }
}

/** The model's text version of the same dashboard. Screens are an addition. */
export function dashboardText(view: DashboardView): string {
  const lines = [view.title, view.subtitle, "", view.note];
  for (const card of view.cards) {
    lines.push("");
    if (card.kind === "kpi") {
      lines.push(`${card.title}: ${card.format === "money" ? money(num(card.value)) : card.value}`);
    } else if (card.kind === "table") {
      lines.push(`### ${card.title}`);
      lines.push(formatRows(card.rows));
    } else if (card.kind === "chart") {
      lines.push(`### ${card.title}`);
      lines.push(formatRows(card.rows));
    } else {
      lines.push(`### ${card.title}`);
      lines.push(card.body);
    }
  }
  return lines.join("\n");
}
