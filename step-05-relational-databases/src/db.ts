import { neon } from "@neondatabase/serverless";

/**
 * Step 05: the business database.
 *
 * Auth data stays in D1, but sales data moves to Neon Postgres, the source of
 * truth for business records from this step on. The Worker talks to Neon over
 * HTTP with `@neondatabase/serverless`, which works inside Cloudflare Workers
 * (no TCP sockets, no connection pool to keep alive between requests).
 *
 * The connection string is a Worker secret, never a file in the repo.
 */
export type AppEnv = Env & { NEON_DATABASE_URL?: string };

export type Row = Record<string, unknown>;

export type Database = {
  /** Run one reviewed, parameterized query. Never SQL written by the model. */
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
};

export class DatabaseSetupError extends Error {}

// Bindings are constant for the life of a Worker instance, so one client per
// environment is enough.
const clients = new WeakMap<object, Database>();

function createDatabase(connectionString: string): Database {
  const sql = neon(connectionString);

  return {
    async query<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
      const rows = await sql.query(text, params);
      return rows as T[];
    },
  };
}

export function getDatabase(env: AppEnv): Database {
  const cached = clients.get(env);
  if (cached) return cached;

  if (!env.NEON_DATABASE_URL) {
    throw new DatabaseSetupError(
      "NEON_DATABASE_URL is not set. Run `npx wrangler secret put NEON_DATABASE_URL` for the deployed Worker, or add it to .dev.vars for local development.",
    );
  }

  const database = createDatabase(env.NEON_DATABASE_URL);
  clients.set(env, database);
  return database;
}

/** One readable message for every database failure a client can hit. */
export function databaseErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof DatabaseSetupError) return message;

  // Neon answers 404 for a database that has no such table, and the connection
  // string names the wrong branch or database the same way.
  if (/relation .* does not exist|database .* does not exist/i.test(message)) {
    return `The Neon database is reachable but the sales tables are missing. Run \`npm run db:migrate\` against this step's Neon branch, then try again. (${message})`;
  }

  if (/password authentication failed|ENOTFOUND|fetch failed|connect/i.test(message)) {
    return `Could not reach Neon with the configured connection string. Check the NEON_DATABASE_URL secret (it must be this step's branch), then try again. (${message})`;
  }

  return `The database query failed: ${message}`;
}
