// Step 15: concrete `OrderImportStore` for the Step-12 bulk-import contract.
// Schema: `db/migrations/0011_order_imports.sql` -- `imports` (documented "imports table in Neon") plus
// `import_rows`, keyed (org_id, import_id, row_number) so retried queue messages are counted once. No fake data,
// no external service. Every method runs inside Step-07 `router.forTenant` (RLS `app.tenant_id` + explicit org_id).
// Tenant ids come from the verified `TenantContext`; mismatched input fails closed. Reasons are bounded text only.
// NOTE: the producer/consumer contract does NOT emit `order.created`; order-import writes orders directly.
import type { TxQueryable } from "../sales/db.js";
import type { TenantContext } from "../tenant/tenant.js";
import { PermanentOrderImportError } from "./order-import-consumer.js";
import type {
  CreateImportInput,
  ImportFailure,
  ImportStatus,
  ImportStatusView,
  OrderImportRouter,
  OrderImportStore,
} from "./order-import-store.js";

const MAX_REASON_CHARS = 300;

function safeReason(reason: string): string {
  const cleaned = reason.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned.length > MAX_REASON_CHARS ? `${cleaned.slice(0, MAX_REASON_CHARS - 3)}...` : cleaned) || "Unknown import failure.";
}

function assertTenant(input: { orgId?: string; userId?: string }, tenant: TenantContext): void {
  if (!tenant.orgId) throw new PermanentOrderImportError("FORBIDDEN: tenant org required.");
  if (input.orgId !== undefined && input.orgId !== tenant.orgId) throw new PermanentOrderImportError("FORBIDDEN: tenant org mismatch.");
  if (input.userId !== undefined && input.userId !== tenant.userId) throw new PermanentOrderImportError("FORBIDDEN: tenant user mismatch.");
}

export class PostgresOrderImportStore implements OrderImportStore {
  constructor(private readonly router: OrderImportRouter) {}

  async createImport(tenant: TenantContext, input: CreateImportInput): Promise<void> {
    assertTenant(input, tenant);
    await this.router.forTenant(tenant, (db) =>
      db.query(
        `INSERT INTO imports (org_id, import_id, user_id, request_id, total_rows, status)
         VALUES ($1,$2,$3,$4,$5,'pending')
         ON CONFLICT (org_id, import_id) DO NOTHING`,
        [tenant.orgId, input.importId, tenant.userId, input.requestId, input.totalRows],
      ),
    );
  }

  async recordInvalidRow(tenant: TenantContext, importId: string, failure: ImportFailure): Promise<void> {
    assertTenant({}, tenant);
    await this.router.forTenant(tenant, async (db) => {
      await this.upsertRow(db, tenant, importId, failure, false);
      await this.refreshStatus(db, tenant, importId);
    });
  }

  async assertImportBelongsToTenant(tenant: TenantContext, importId: string): Promise<void> {
    assertTenant({}, tenant);
    const found = await this.router.forTenant(tenant, async (db) => {
      const res = await db.query(`SELECT 1 AS ok FROM imports WHERE org_id=$1 AND import_id=$2`, [tenant.orgId, importId]);
      return res.rows.length > 0;
    });
    // RLS hides other companies' rows, so a foreign import id is indistinguishable from a missing one (fail closed).
    if (!found) throw new PermanentOrderImportError("import not found");
  }

  async recordRowSucceeded(tenant: TenantContext, importId: string, rowNumber: number): Promise<void> {
    assertTenant({}, tenant);
    await this.router.forTenant(tenant, async (db) => {
      await db.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, reason, transient)
         VALUES ($1,$2,$3,'succeeded',NULL,false)
         ON CONFLICT (org_id, import_id, row_number) DO UPDATE
           SET status='succeeded', reason=NULL, transient=false, updated_at=now()`,
        [tenant.orgId, importId, rowNumber],
      );
      await this.refreshStatus(db, tenant, importId);
    });
  }

  async recordRowFailed(tenant: TenantContext, importId: string, failure: ImportFailure, transient: boolean): Promise<void> {
    assertTenant({}, tenant);
    await this.router.forTenant(tenant, async (db) => {
      await this.upsertRow(db, tenant, importId, failure, transient);
      await this.refreshStatus(db, tenant, importId);
    });
  }

  async getStatus(tenant: TenantContext, importId: string): Promise<ImportStatusView | null> {
    assertTenant({}, tenant);
    return this.router.forTenant(tenant, async (db) => {
      const res = await db.query(
        `SELECT i.import_id, i.total_rows,
                COALESCE(SUM(CASE WHEN r.status='succeeded' THEN 1 ELSE 0 END),0)::int AS succeeded_rows,
                COALESCE(SUM(CASE WHEN r.status='failed' THEN 1 ELSE 0 END),0)::int AS failed_rows
         FROM imports i
         LEFT JOIN import_rows r ON r.org_id=i.org_id AND r.import_id=i.import_id
         WHERE i.org_id=$1 AND i.import_id=$2
         GROUP BY i.org_id, i.import_id, i.total_rows`,
        [tenant.orgId, importId],
      );
      const row = res.rows[0];
      if (!row) return null;

      const totalRows = Number(row.total_rows);
      const processedRows = Number(row.succeeded_rows);
      const failedRows = Number(row.failed_rows);
      const done = processedRows + failedRows;
      const finished = totalRows === 0 || done >= totalRows;
      const status: ImportStatus = !finished ? (done > 0 ? "processing" : "pending") : failedRows > 0 ? "completed_with_failures" : "completed";

      const failuresRes = await db.query(
        `SELECT row_number, reason FROM import_rows
         WHERE org_id=$1 AND import_id=$2 AND status='failed'
         ORDER BY row_number LIMIT 20`,
        [tenant.orgId, importId],
      );
      return {
        importId,
        status,
        totalRows,
        processedRows,
        failedRows,
        finished,
        failures: failuresRes.rows.map((r) => ({ rowNumber: Number(r.row_number), reason: safeReason(String(r.reason ?? "Import row failed.")) })),
      };
    });
  }

  private async upsertRow(db: TxQueryable, tenant: TenantContext, importId: string, failure: ImportFailure, transient: boolean): Promise<void> {
    await db.query(
      `INSERT INTO import_rows (org_id, import_id, row_number, status, reason, transient)
       VALUES ($1,$2,$3,'failed',$4,$5)
       ON CONFLICT (org_id, import_id, row_number) DO UPDATE
         SET status='failed', reason=EXCLUDED.reason, transient=EXCLUDED.transient, updated_at=now()
         WHERE import_rows.status <> 'succeeded'`,
      [tenant.orgId, importId, failure.rowNumber, safeReason(failure.reason), transient],
    );
  }

  /** Recompute stored status from row facts so it cannot drift; counts are idempotent (PK per row). */
  private async refreshStatus(db: TxQueryable, tenant: TenantContext, importId: string): Promise<void> {
    await db.query(
      `UPDATE imports i SET status = s.status, updated_at = now()
       FROM (
         SELECT CASE
                  WHEN i2.total_rows = 0 THEN 'completed'
                  WHEN COUNT(r.*) FILTER (WHERE r.status IN ('succeeded','failed')) >= i2.total_rows
                    THEN CASE WHEN COUNT(r.*) FILTER (WHERE r.status='failed') > 0
                              THEN 'completed_with_failures' ELSE 'completed' END
                  WHEN COUNT(r.*) > 0 THEN 'processing'
                  ELSE 'pending'
                END AS status
         FROM imports i2
         LEFT JOIN import_rows r ON r.org_id=i2.org_id AND r.import_id=i2.import_id
         WHERE i2.org_id=$1 AND i2.import_id=$2
         GROUP BY i2.org_id, i2.import_id, i2.total_rows
       ) s
       WHERE i.org_id=$1 AND i.import_id=$2`,
      [tenant.orgId, importId],
    );
  }
}
