// Local-only Postgres reader. Connection string from env DATABASE_URL; NEVER printed. No remote in tests.
// Read-only transaction; attach pg Client 'error' listener (dropped connection logged, not unhandled crash).
// org_id scoping is enforced inside fixed SQL ($1); no caller-supplied org. No writes.
import pg from "pg";

const { Client } = pg;

// Redact connection strings / credentials from error text before logging.
// Never log `err.query`, `err.parameters`, `err.stack`, or `connectionString`; only a redacted `err.message`.
function redact(s: unknown): string {
  return String(s).replace(/postgres(ql)?:\/\/[^\s"']+/gi, "postgres://[redacted]");
}

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

export async function withCompanyDb<T>(databaseUrl: string, fn: (db: Queryable) => Promise<T>): Promise<T> {
  if (!databaseUrl) throw new Error("DATABASE_URL is not set (value not shown).");
  const client = new Client({ connectionString: databaseUrl });
  client.on("error", (err) => { console.error("pg client error:", redact(err?.message ?? err)); });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const db: Queryable = { query: (text, params) => client.query(text, params as any[]) as any };
    const result = await fn(db);
    await client.query("ROLLBACK"); // read-only; nothing to commit
    return result;
  } finally {
    await client.end().catch(() => {});
  }
}
