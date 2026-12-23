import type { Client } from "pg";

/**
 * Step 12: the imports and import_rows tables (migration 0013). Every function
 * here runs inside a forTenant transaction, so row-level security limits it to
 * the company set for that transaction. They take orgId as well and put it in
 * every WHERE, so a query never relies on row-level security alone.
 */

export type ImportStatus = "running" | "finished" | "refused" | "failed";

export async function createImport(
  db: Client,
  i: { orgId: string; importId: string; startedBy: string; requestId: string; fileName: string | null; rowsTotal: number },
): Promise<void> {
  await db.query(
    `insert into imports (org_id, import_id, started_by, request_id, file_name, rows_total) values ($1, $2, $3, $4, $5, $6)`,
    [i.orgId, i.importId, i.startedBy, i.requestId, i.fileName, i.rowsTotal],
  );
}

/**
 * Records rows as failed, with a reason the user can act on. A row that is
 * already recorded is left as it is (ON CONFLICT DO NOTHING): a message that
 * arrives twice, or a dead-letter message for rows that were partly done, never
 * overwrites what happened the first time.
 */
export async function recordFailedRows(db: Client, orgId: string, importId: string, rows: ReadonlyArray<{ row: number; reason: string }>): Promise<void> {
  if (rows.length === 0) return;
  await db.query(
    `insert into import_rows (org_id, import_id, row_number, status, reason)
     select $1, $2, r.row_number, 'failed', left(r.reason, 300)
     from unnest($3::int[], $4::text[]) as r(row_number, reason)
     on conflict (org_id, import_id, row_number) do nothing`,
    [orgId, importId, rows.map((r) => r.row), rows.map((r) => r.reason)],
  );
}

/** Records rows as imported into an order. */
export async function recordImportedRows(db: Client, orgId: string, importId: string, rows: readonly number[], orderNumber: string): Promise<void> {
  await db.query(
    `insert into import_rows (org_id, import_id, row_number, status, order_number)
     select $1, $2, r, 'imported', $3 from unnest($4::int[]) as r
     on conflict (org_id, import_id, row_number) do nothing`,
    [orgId, importId, orderNumber, rows],
  );
}

/**
 * Marks a running import finished once every one of its rows is recorded
 * (imported or failed). Called after each message, by whichever message
 * happens to record the last rows: messages can arrive in any order.
 */
export async function finishIfComplete(db: Client, orgId: string, importId: string): Promise<void> {
  await db.query(
    `update imports i set status = 'finished', finished_at = now()
     where i.org_id = $1 and i.import_id = $2 and i.status = 'running'
       and i.rows_total = (select count(*) from import_rows r where r.org_id = i.org_id and r.import_id = i.import_id)`,
    [orgId, importId],
  );
}

/** Stops an import before its end (refused, or failed to queue), with a reason. Only a running import changes. */
export async function stopImport(db: Client, orgId: string, importId: string, status: "refused" | "failed", reason: string): Promise<void> {
  await db.query(
    `update imports set status = $3, status_reason = left($4, 500), finished_at = now()
     where org_id = $1 and import_id = $2 and status = 'running'`,
    [orgId, importId, status, reason],
  );
}
