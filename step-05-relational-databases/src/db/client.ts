import { Client } from "pg";

/**
 * Runs `work` with a fresh connection to Neon, and always closes it afterwards.
 *
 * Why a new connection for every call, and never one at module level?
 *   - A Worker must not keep state between requests (book lesson 17.4), and an
 *     open socket is state: Cloudflare may freeze or move this copy of the
 *     Worker at any moment, and a socket opened for one request can't be used
 *     by another.
 *   - Opening a connection costs a few round trips to the database. That is
 *     fine for now; step 6 puts Hyperdrive in front of Neon, which keeps a warm
 *     pool next to the database. Only the connection string changes then.
 *
 * Pass the connection string in (rather than reading env here), so the caller
 * decides which database to use: DATABASE_URL today, Hyperdrive from step 6.
 */
export async function withDb<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString });
  // Errors that belong to no query (the network dropping, or the socket
  // reporting it closed after end() on Workers) arrive as "error" events. With
  // no listener they would crash the request, so log them instead. Query errors
  // are not affected: they still reject the query's promise.
  db.on("error", (error) => console.warn(JSON.stringify({ event: "db_connection_error", message: error.message })));
  await db.connect();
  try {
    return await work(db);
  } finally {
    // Close even if `work` threw, so a failed query never leaves a socket open.
    await db.end();
  }
}
