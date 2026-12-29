// Business database (Neon Postgres) helpers.
// D1 stays for auth only; this module owns all business data access.
import { Pool } from "pg";

export type BusinessEnv = { NEON_DB_URL?: string };

export function getPool(env: BusinessEnv): Pool {
  if (!env.NEON_DB_URL) {
    throw new Error("NEON_DB_URL is not set. Run: cf workers secrets update NEON_DB_URL");
  }
  const pool = new Pool({ connectionString: env.NEON_DB_URL });
  // Log a dropped connection instead of letting it become an unhandled rejection.
  pool.on("error", (err: Error) => {
    console.error("Unhandled pg client error (logged, not crashing):", err);
  });
  return pool;
}

// Run fn inside a transaction with app.tenant_id set so RLS policies apply.
export async function withTenant<T>(
  pool: import("pg").Pool,
  orgId: string,
  fn: (client: import("pg").PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
