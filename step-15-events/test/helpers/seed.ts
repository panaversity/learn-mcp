import { withDb } from "../../src/db/client";

// Test setup and cleanup run as the OWNER role (env.TEST_OWNER_DATABASE_URL),
// because they copy the demo company's rows, which row-level security hides
// from the Worker's stockroom_app role. The tools under test never use this.

// Parents before children. Step 8 adds the policy documents and their passages
// (with embeddings), under the same forced row-level security, and step 12 the
// order imports and their rows (the demo company has none, so seeding copies none),
// and step 13 the sales reports (none for the demo company either).
export const BUSINESS_TABLES = ["categories", "products", "customers", "orders", "order_items", "policy_documents", "policy_passages", "imports", "import_rows", "reports", "events", "threshold_events"] as const;
export type BusinessTable = (typeof BUSINESS_TABLES)[number];

const COLUMNS: Record<BusinessTable, string> = {
  categories: "category_id, name",
  products: "product_id, category_id, name, list_price",
  customers: "customer_id, name, email, city",
  orders: "order_number, customer_id, order_date",
  order_items: "order_number, product_id, quantity, unit_price",
  policy_documents: "document_id, title, version",
  policy_passages: "document_id, line, content, embedding, embedding_model",
  imports: "import_id, started_by, request_id, file_name, rows_total, status",
  import_rows: "import_id, row_number, status, order_number, reason",
  reports: "report_id, started_by, request_id, period_from, period_to, status, stage, result, published_at",
  // Step 15: the outbox (the demo company has no events, so seeding copies none).
  events: "event_id, name, data, occurred_at, user_id, request_id, published_at",
  threshold_events: "month, threshold, event_id",
};

/** Copies the demo company's sales into `orgId` (parents first), like scripts/seed-company.mjs. */
export function seedCompany(ownerUrl: string, orgId: string): Promise<void> {
  return withDb(ownerUrl, async (db) => {
    for (const table of BUSINESS_TABLES) {
      await db.query(
        `insert into ${table} (org_id, ${COLUMNS[table]}) overriding system value
         select $1, ${COLUMNS[table]} from ${table} where org_id = 'demo'`,
        [orgId],
      );
    }
  });
}

/** Deletes every row of `orgId` (children first). DELETE, never TRUNCATE: neither role may truncate. */
export function removeCompany(ownerUrl: string, orgId: string): Promise<void> {
  return withDb(ownerUrl, async (db) => {
    for (const table of [...BUSINESS_TABLES].reverse()) {
      await db.query(`delete from ${table} where org_id = $1`, [orgId]);
    }
  });
}

/** How many rows `orgId` has in each business table, counted by the owner (the ground truth). */
export function ownerCounts(ownerUrl: string, orgId: string): Promise<Record<BusinessTable, number>> {
  return withDb(ownerUrl, async (db) => {
    const counts = {} as Record<BusinessTable, number>;
    for (const table of BUSINESS_TABLES) {
      const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from ${table} where org_id = $1`, [orgId]);
      counts[table] = rows[0]!.n;
    }
    return counts;
  });
}

/** Zero rows in every business table: what a company has in a database it doesn't live in. */
export function emptyCounts(): Record<BusinessTable, number> {
  return Object.fromEntries(BUSINESS_TABLES.map((t) => [t, 0])) as Record<BusinessTable, number>;
}
