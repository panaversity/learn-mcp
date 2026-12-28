import { Client } from "pg";
import { errorCode } from "../security/redact";

/**
 * Runs `work` with a fresh connection to Neon, and always closes it afterwards.
 *
 * Tools never call this directly: they use forTenant() (db/tenant.ts), which
 * adds the transaction and the company. A query run here directly has no
 * company set, so row-level security shows it nothing.
 *
 * Why a new connection for every call, and never one at module level?
 *   - A Worker must not keep state between requests (book lesson 17.4), and an
 *     open socket is state: Cloudflare may freeze or move this copy of the
 *     Worker at any moment, and a socket opened for one request can't be used
 *     by another.
 *   - It is cheap: from step 6 the connection string is Hyperdrive's
 *     (env.HYPERDRIVE.connectionString), and Hyperdrive answers from a warm
 *     pool next to the database, so "connecting" is a short hop, not a fresh
 *     TLS handshake and login to Neon. end() hands the connection back.
 *
 * Pass the connection string in (rather than reading env here), so the caller
 * decides which database to use, and tests can point it elsewhere.
 */
export async function withDb<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString });
  // Errors that belong to no query (the network dropping, or the socket
  // reporting it closed after end() on Workers) arrive as "error" events. With
  // no listener they would crash the request, so log them instead. Query errors
  // are not affected: they still reject the query's promise.
  db.on("error", (error) => console.warn(JSON.stringify({ event: "db_connection_error", code: errorCode(error) })));
  await db.connect();
  try {
    return await work(db);
  } finally {
    // Close even if `work` threw, so a failed query never leaves a socket open.
    await db.end();
  }
}

/**
 * Runs `work` inside one transaction: every write in it is saved together at
 * COMMIT, or none is (ROLLBACK) if anything throws, so an order can never be
 * saved without its lines.
 *
 * Through Hyperdrive this is also the unit of pooling: a transaction keeps
 * one real Postgres connection from BEGIN to COMMIT, and gives it back after.
 */
export async function inTransaction<T>(db: Client, work: () => Promise<T>, options: { readOnly?: boolean } = {}): Promise<T> {
  await db.query(options.readOnly ? "begin read only" : "begin");
  try {
    const result = await work();
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}
