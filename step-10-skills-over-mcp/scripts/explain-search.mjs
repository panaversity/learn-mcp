// Shows how Postgres runs search_sales_policy's query for one company, with
// EXPLAIN (book field guide F4, blocks 11 and 12), and how much space the
// vectors take.
//
//   npm run db:explain -- <company id>                dev branch
//   npm run db:explain -- <company id> --production   production branch
//
// It runs as the stockroom_app role (the Worker's own role, from .env or
// .env.production), with the company set for the transaction exactly as
// forTenant() does, so row-level security applies just as in the Worker. The
// transaction is rolled back: nothing changes.
//
// Two plans:
//   1. as the planner chooses: at a few dozen passages per company it reads
//      the company's rows by its primary key and sorts them by distance (an
//      exact search), because that is cheaper than walking a vector index;
//   2. with sequential scans and plain index scans discouraged, to prove the
//      HNSW index (migration 0010) CAN serve this query shape: ORDER BY the
//      distance, with a LIMIT.
import pg from "pg";
import { appKeyFor } from "./owner-env.mjs";

const orgId = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!orgId) {
  console.error("Usage: npm run db:explain -- <company id> [--production]");
  process.exit(1);
}
const url = process.env[appKeyFor("shared")];
if (!url) {
  console.error(`${appKeyFor("shared")} is not set. Run npm run db:app-role first.`);
  process.exit(1);
}

const SEARCH = `
  explain (costs off)
  select p.document_id, p.line, 1 - (p.embedding <=> (select embedding from policy_passages limit 1)) as similarity
  from policy_passages p
  where p.org_id = $1 and p.embedding_model = '@cf/baai/bge-m3'
  order by p.embedding <=> (select embedding from policy_passages limit 1)
  limit 3`;

const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  await db.query("begin");
  await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
  const { rows: [size] } = await db.query(`
    select count(*)::int as passages,
           coalesce(avg(pg_column_size(embedding)), 0)::int as vector_bytes,
           coalesce(avg(pg_column_size(content)), 0)::int as text_bytes
    from policy_passages`);
  console.log(`Company ${orgId}: ${size.passages} passages; each embedding takes ${size.vector_bytes} bytes, its text ${size.text_bytes}.\n`);

  console.log("1. The plan Postgres chooses:");
  for (const r of (await db.query(SEARCH, [orgId])).rows) console.log("   " + r["QUERY PLAN"]);

  // Discourage the other plans for this transaction only, to see the vector index used.
  await db.query("select set_config('enable_seqscan', 'off', true), set_config('enable_indexscan', 'on', true), set_config('enable_bitmapscan', 'off', true), set_config('enable_sort', 'off', true)");
  console.log("\n2. With sequential scans and sorts discouraged (proves the HNSW index can serve the query):");
  for (const r of (await db.query(SEARCH, [orgId])).rows) console.log("   " + r["QUERY PLAN"]);
} finally {
  await db.query("rollback");
  await db.end();
}
