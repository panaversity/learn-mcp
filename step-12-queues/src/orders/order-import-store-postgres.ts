import type { TxQueryable } from "../sales/db.js";
import type { TenantContext } from "../tenant/tenant.js";
import { PermanentOrderImportError } from "./order-import-consumer.js";
import type { CreateImportInput, ImportFailure, ImportStatus, ImportStatusView, OrderImportRouter, OrderImportStore } from "./order-import-store.js";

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

/** Concrete tenant-scoped store for the imports/import_rows tables created by migration 0010. */
export class PostgresOrderImportStore implements OrderImportStore {
  constructor(private readonly router: OrderImportRouter) {}

  async createImport(tenant: TenantContext, input: CreateImportInput): Promise<void> {
    assertTenant(input, tenant);
    await this.router.forTenant(tenant, (db) => db.query(
      `INSERT INTO imports (org_id, import_id, user_id, request_id, total_rows, status)
       VALUES ($1,$2,$3,$4,$5,'pending')
       ON CONFLICT (org_id, import_id) DO NOTHING`,
      [tenant.orgId, input.importId, tenant.userId, input.requestId, input.totalRows],
    ));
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
      const res = await db.query("SELECT 1 AS ok FROM imports WHERE org_id=$1 AND import_id=$2 AND user_id=$3", [tenant.orgId, importId, tenant.userId]);
      return res.rows.length > 0;
    });
    if (!found) throw new PermanentOrderImportError("import not found");
  }

  async refuseImport(tenant: TenantContext, importId: string, reason: string): Promise<void> {
    assertTenant({}, tenant);
    const safe = safeReason(reason);
    await this.router.forTenant(tenant, async (db) => {
      await db.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, reason, transient)
         SELECT i.org_id, i.import_id, generated.row_number, 'failed', $3, false
         FROM imports i
         CROSS JOIN LATERAL generate_series(1, i.total_rows) AS generated(row_number)
         WHERE i.org_id=$1 AND i.import_id=$2 AND i.user_id=$4
         ON CONFLICT (org_id, import_id, row_number) DO UPDATE
           SET status='failed', reason=EXCLUDED.reason, transient=false, updated_at=now()
           WHERE import_rows.status <> 'succeeded'`,
        [tenant.orgId, importId, safe, tenant.userId],
      );
      await db.query("UPDATE imports SET status='failed', updated_at=now() WHERE org_id=$1 AND import_id=$2 AND user_id=$3", [tenant.orgId, importId, tenant.userId]);
    });
  }

  async recordRowSucceeded(tenant: TenantContext, importId: string, rowNumber: number, transaction?: TxQueryable): Promise<void> {
    assertTenant({}, tenant);
    const record = async (db: TxQueryable) => {
      await db.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, reason, transient)
         VALUES ($1,$2,$3,'succeeded',NULL,false)
         ON CONFLICT (org_id, import_id, row_number) DO UPDATE
           SET status='succeeded', reason=NULL, transient=false, updated_at=now()`,
        [tenant.orgId, importId, rowNumber],
      );
      await this.refreshStatus(db, tenant, importId);
    };
    if (transaction) await record(transaction);
    else await this.router.forTenant(tenant, record);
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
        `SELECT i.import_id, i.total_rows, i.status,
                COALESCE(SUM(CASE WHEN r.status='succeeded' THEN 1 ELSE 0 END),0)::int AS succeeded_rows,
                COALESCE(SUM(CASE WHEN r.status='failed' THEN 1 ELSE 0 END),0)::int AS failed_rows
         FROM imports i
         LEFT JOIN import_rows r ON r.org_id=i.org_id AND r.import_id=i.import_id
         WHERE i.org_id=$1 AND i.import_id=$2 AND i.user_id=$3
         GROUP BY i.org_id, i.import_id, i.total_rows, i.status`,
        [tenant.orgId, importId, tenant.userId],
      );
      const row = res.rows[0];
      if (!row) return null;

      const totalRows = Number(row.total_rows);
      const processedRows = Number(row.succeeded_rows);
      const failedRows = Number(row.failed_rows);
      const done = processedRows + failedRows;
      const finished = totalRows === 0 || done >= totalRows;
      const status: ImportStatus = row.status === "failed" ? "failed" : !finished ? (done > 0 ? "processing" : "pending") : failedRows > 0 ? "completed_with_failures" : "completed";
      const failuresRes = await db.query(
        `SELECT row_number, reason FROM import_rows
         WHERE org_id=$1 AND import_id=$2 AND status='failed'
         ORDER BY row_number LIMIT 20`,
        [tenant.orgId, importId],
      );
      return {
        importId, status, totalRows, processedRows, failedRows, finished,
        failures: failuresRes.rows.map((failure) => ({ rowNumber: Number(failure.row_number), reason: safeReason(String(failure.reason ?? "Import row failed.")) })),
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

  private async refreshStatus(db: TxQueryable, tenant: TenantContext, importId: string): Promise<void> {
    await db.query(
      `UPDATE imports i SET status = s.status, updated_at = now()
       FROM (
         SELECT CASE
                  WHEN i2.status = 'failed' THEN 'failed'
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
