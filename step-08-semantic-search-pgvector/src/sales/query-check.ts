// Step 06 query-level check (book lesson 19.12, planted-bug check).
// Row-level security is the second layer; it does NOT prove our own queries are org-scoped. A query that forgets
// `org_id` still returns correct results *because RLS hides other tenants* -- the data matrix cannot catch it.
// This check inspects the queries themselves and FAILS if a business query is not scoped by org_id.
// (Companion: run the same query as a BYPASSRLS role on a test DB and assert no cross-tenant rows -- see tests.)

/** Business tables that carry org_id and are under row-level security. */
export const ORG_SCOPED_TABLES = [
  "categories",
  "products",
  "customers",
  "orders",
  "order_items",
  "flat_sales", // staging.flat_sales
  "staging.flat_sales",
] as const;

const CATALOG_SOURCES = [
  "pg_constraint",
  "pg_class",
  "pg_namespace",
  "pg_attribute",
  "pg_policy",
  "pg_roles",
  "pg_proc",
  "information_schema",
  "pg_views",
  "pg_matviews",
];

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/** Does this SQL reference one of the org-scoped business tables as a target/source (not a catalog table)? */
export function referencesBusinessTable(sql: string): boolean {
  const s = stripComments(sql).toLowerCase();
  // ignore catalog reads
  if (CATALOG_SOURCES.some((c) => s.includes(c))) {
    // a statement could both read a catalog and a business table; only treat as business if a business table appears
  }
  return ORG_SCOPED_TABLES.some((t) => {
    const name = t.includes(".") ? t : `(?:[a-z_]+\\.)?${t}`;
    // word-boundary table reference (FROM x, JOIN x, UPDATE x, INSERT INTO x, DELETE FROM x)
    const re = new RegExp(`(?:from|join|update|into|table)\\s+${name}\\b`, "i");
    return re.test(s);
  });
}

/**
 * Throw if `sql` touches a business table but is not scoped by org_id.
 * SELECT/UPDATE/DELETE require org_id (read/write filter); INSERT requires the org_id column (WITH CHECK).
 * `app.tenant_id` policy is the DB backstop; this verifies the application query ALSO filters.
 */
export function assertOrgScopedSql(sql: string, label = "query"): void {
  const s = stripComments(sql);
  if (!referencesBusinessTable(s)) return; // not a business-row query
  if (!/\borg_id\b/i.test(s)) {
    throw new QueryScopeError(label, "business query has no org_id scope");
  }
}

export class QueryScopeError extends Error {
  constructor(public label: string, message: string) {
    super(`${label}: ${message}`);
    this.name = "QueryScopeError";
  }
}

/** Assert every captured query is org-scoped. Returns the count checked. */
export function assertAllOrgScoped(queries: string[]): number {
  let checked = 0;
  for (const [i, q] of queries.entries()) {
    assertOrgScopedSql(q, `query[${i}]`);
    if (referencesBusinessTable(q)) checked++;
  }
  return checked;
}
