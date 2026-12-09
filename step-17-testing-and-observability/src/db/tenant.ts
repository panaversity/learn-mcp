import type { Client } from "pg";
import type { TenantContext } from "../tenant";
import { withSpan } from "../observability/spans";
import { inTransaction, withDb } from "./client";

/**
 * What forTenant needs: the tenant context (for the company) and where the
 * database is (from the tenant router, src/db/router.ts).
 */
export type TenantDatabase = {
  tenant: Pick<TenantContext, "orgId">;
  /** env.HYPERDRIVE.connectionString: the stockroom_app role, through Hyperdrive. */
  databaseUrl: string;
};

/**
 * The ONE place that tells Postgres which company a query is for (book
 * lessons 19.8 and 19.9). Every tool that touches business data runs its
 * queries inside it:
 *
 *   BEGIN [READ ONLY];
 *   SELECT set_config('app.tenant_id', $1, true);   -- $1: the company from the verified token
 *   ...the tool's queries...
 *   COMMIT;
 *
 * Row-level security (migration 0006) then shows and accepts only that
 * company's rows. Three details matter:
 *   - The company comes from ctx.tenant, resolved from the token in index.ts,
 *     never from tool input or the model.
 *   - It travels as a parameter ($1), never pasted into the SQL text.
 *   - The `true` makes the setting last for this transaction only. Hyperdrive
 *     hands the same pooled connection to another request after COMMIT; with
 *     `false` the setting would still be there, set to the previous caller's
 *     company. Outside a transaction it wouldn't hold even for the next query.
 *
 * Read-only tools pass { readOnly: true }: Postgres then refuses any write in
 * that transaction, whatever the query says.
 */
export function forTenant<T>(ctx: TenantDatabase, work: (db: Client) => Promise<T>, options: { readOnly?: boolean } = {}): Promise<T> {
  // Step 17: one span per transaction (Hyperdrive and Neon are not traced by
  // Cloudflare on their own), with the company id and whether it only reads.
  const readOnly = options.readOnly ?? false;
  return withSpan("db.transaction", { "db.system": "postgresql", "db.read_only": readOnly, "stockroom.org_id": ctx.tenant.orgId }, () =>
    withDb(ctx.databaseUrl, (db) =>
      inTransaction(
        db,
        async () => {
          await db.query("select set_config('app.tenant_id', $1, true)", [ctx.tenant.orgId]);
          return work(db);
        },
        { readOnly },
      ),
    ),
  );
}
