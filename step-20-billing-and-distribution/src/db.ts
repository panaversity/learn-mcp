import { Client } from "pg";

/**
 * Step 06: the business database, the production way.
 *
 * Two changes from step 05:
 *
 * 1. **Hyperdrive.** The Worker no longer opens a connection to Neon itself.
 *    Hyperdrive keeps a warm pool of Postgres connections close to the Worker
 *    and hands each request a cheap one, so a hundred concurrent tool calls do
 *    not become a hundred Neon connections. The binding is `HYPERDRIVE`.
 * 2. **One company per transaction.** Every tool runs inside `forTenant`, which
 *    opens a transaction, sets `app.tenant_id` to the caller's company (from the
 *    verified token, never from tool input), runs the tool's queries and
 *    commits. Row-level security in the database reads that setting, so a query
 *    that forgets `where org_id = ...` still cannot see another company's rows.
 *
 * `set_config('app.tenant_id', $1, true)` is transaction-local (the `true`), so
 * the setting disappears at commit or rollback. A pooled connection handed to
 * the next company therefore never carries the last company's identity.
 */

export type AppEnv = Env & { HYPERDRIVE?: { connectionString: string } };

export type Row = Record<string, unknown>;

/** Run one reviewed, parameterized query. Never SQL written by the model. */
export type Query = <T extends Row = Row>(text: string, params?: unknown[]) => Promise<T[]>;

export type TenantSession = {
  /** The company this transaction is scoped to, from the verified token. */
  orgId: string;
  query: Query;
};

export type Database = {
  /**
   * Run `work` in one transaction with `app.tenant_id` set, and commit only if
   * it succeeds. Anything the work throws rolls the whole transaction back.
   */
  forTenant<T>(orgId: string, work: (session: TenantSession) => Promise<T>): Promise<T>;
  /**
   * Step 20: the Stripe webhook's read path.
   *
   * A webhook has no signed-in person, so there is no company to set as the
   * tenant, yet the company is exactly what the event must be resolved to. This
   * transaction sets `app.billing_webhook = 'on'` instead, and only the two
   * mapping tables (`stripe_checkout_sessions`, `stripe_events`) have a policy
   * that accepts it — and only for reading. Every write the webhook makes still
   * runs through `forTenant(companyFromTheRow)`, under the normal policy.
   *
   * Optional so a test client that only models `forTenant` still satisfies the
   * type; the webhook path says so plainly when it is missing.
   */
  forBilling?<T>(work: (session: { query: Query }) => Promise<T>): Promise<T>;
};

export class DatabaseSetupError extends Error {}

export function getDatabase(env: AppEnv): Database {
  const connectionString = env.HYPERDRIVE?.connectionString;

  if (!connectionString) {
    throw new DatabaseSetupError(
      "HYPERDRIVE is not bound. Run `npx wrangler hyperdrive create stockroom-step-06 --connection-string=\"<this step's Neon branch>\"`, paste the id into wrangler.jsonc, and for local development set CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars.",
    );
  }

  /** One transaction, one client, and the setting the caller needs. */
  const transact = async <T>(
    orgId: string,
    applySetting: (client: Client) => Promise<unknown>,
    work: (session: { orgId: string; query: Query }) => Promise<T>,
  ): Promise<T> => {
    const client = new Client({ connectionString });

    await client.connect();
    try {
      // Hyperdrive does the pooling; this client is a short-lived handle on it.
      await client.query("begin");
      await applySetting(client);

      const session = {
        orgId,
        query: async <T extends Row = Row>(text: string, params: unknown[] = []) => {
          const result = await client.query(text, params);
          return result.rows as T[];
        },
      };

      const value = await work(session);
      await client.query("commit");
      return value;
    } catch (error) {
      try {
        await client.query("rollback");
      } catch {
        // The connection is already gone; the rollback happened server-side.
      }
      throw error;
    } finally {
      await client.end().catch(() => undefined);
    }
  };

  return {
    forBilling(work) {
      // Only the webhook sets this, and only after its signature was verified.
      return transact("", (client) =>
        client.query("select set_config('app.billing_webhook', 'on', true)"),
        work,
      );
    },

    forTenant(orgId, work) {
      // The company is a bound parameter, and `true` makes it local to this
      // transaction, so nothing survives into the next request.
      return transact(
        orgId,
        (client) => client.query("select set_config('app.tenant_id', $1, true)", [orgId]),
        (session) => work(session),
      );
    },
  };
}

/** One readable message for every database failure a client can hit. */
export function databaseErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof DatabaseSetupError) return message;

  // The database refused a write because the row's company is not the company
  // this transaction is scoped to. That is the guarantee working, not a bug, so
  // say so plainly instead of reporting another company's id.
  if (/row-level security policy/i.test(message)) {
    return "The database refused that write: the row belongs to a different company than the signed-in user. Nothing was saved.";
  }

  // RLS filters reads too: with no company set, a query sees nothing at all.
  if (/unrecognized configuration parameter|current transaction is aborted/i.test(message)) {
    return `The database transaction failed and was rolled back. Nothing was saved. (${message})`;
  }

  if (/relation .* does not exist|database .* does not exist/i.test(message)) {
    return `The Neon database is reachable but the sales tables are missing. Run \`npm run db:migrate\` against this step's Neon branch, then try again. (${message})`;
  }

  if (/password authentication failed|ENOTFOUND|fetch failed|connect|ECONNREFUSED/i.test(message)) {
    return `Could not reach Postgres through Hyperdrive. Check the Hyperdrive configuration (it must point at this step's Neon branch), then try again. (${message})`;
  }

  return `The database query failed: ${message}`;
}
