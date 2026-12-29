import { Client } from "pg";

type DbSpanHook = <T>(operation: () => Promise<T>) => Promise<T>;

// The Worker entry installs a tracing wrapper here (src/index.ts). This module
// is also imported by the Node migration and seeding scripts, which have no
// Workers tracing, so the default stays a no-op.
let dbSpanHook: DbSpanHook = (operation) => operation();

export function setDbSpanHook(hook: DbSpanHook): void {
  dbSpanHook = hook;
}

/** Create a short-lived PostgreSQL client and handle errors emitted after connect. */
export function createPostgresClient(connectionString: string, label: string): Client {
  const client = new Client({ connectionString });
  client.on("error", (error: Error) => {
    // Only the error's name and SQLSTATE: messages can carry SQL, values or hosts.
    console.error(`${label} PostgreSQL client error: ${safePostgresErrorSummary(error)}`);
  });
  return client;
}

/** Keep a client scoped to one operation; never retain it across Worker requests. */
export async function withPostgresClient<T>(
  connectionString: string,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  const client = new Client({ connectionString });
  let connected = false;
  let closing = false;
  client.on("error", (error: Error) => {
    if (closing && error.message === "This socket has been closed.") return;
    console.error(`Worker PostgreSQL client error: ${safePostgresErrorSummary(error)}`);
  });

  try {
    await client.connect();
    connected = true;
    return await operation(client);
  } finally {
    if (connected) {
      closing = true;
      await client.end().catch((error: Error) => {
        console.error(`Worker PostgreSQL client close error: ${safePostgresErrorSummary(error)}`);
      });
    }
  }
}

/** Extract only non-sensitive error metadata (no row values, SQL details, or secrets). */
export function safePostgresErrorSummary(error: unknown): string {
  if (error && typeof error === "object") {
    const code = "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;
    const name = "name" in error && typeof (error as { name?: unknown }).name === "string"
      ? (error as { name: string }).name
      : "Error";
    return code ? `${name} (${code})` : name;
  }
  return "UnknownError";
}

/** Run multiple SQL statements atomically in a single BEGIN/COMMIT transaction. */
export async function withTransaction<T>(
  connectionString: string,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  return withPostgresClient(connectionString, async (client) => {
    await client.query("BEGIN");
    try {
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

/**
 * Scope a database transaction to one verified company using transaction-local
 * `set_config('app.tenant_id', $1, true)` so pooled connections never leak tenant state.
 */
export async function forTenant<T>(
  ctx: { orgId: string },
  connectionString: string,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  const orgId = ctx.orgId.trim();
  if (!orgId) {
    throw new Error("A verified non-empty orgId is required for tenant-scoped database access.");
  }
  return dbSpanHook(() => withTransaction(connectionString, async (client) => {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return operation(client);
  }));
}
