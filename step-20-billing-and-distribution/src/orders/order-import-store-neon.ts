import type { TenantContext } from "../tenant/tenant.js";
import { PermanentOrderImportError } from "./order-import-consumer.js";
import type { TxQueryable } from "../sales/db.js";
import type { CreateImportInput, ImportFailure, ImportStatus, ImportStatusView, OrderImportRouter, OrderImportStore } from "./order-import-store.js";

const ORG_SCOPE = "org_id=current_setting('app.tenant_id',true) AND org_id=$1";

/** Neon-backed import status store. Progress is derived from unique row records, so queue redelivery cannot inflate counts. */
export class NeonOrderImportStore implements OrderImportStore {
  constructor(private readonly router: OrderImportRouter) {}

  private run<T>(tenant: TenantContext, work: (db: TxQueryable) => Promise<T>): Promise<T> {
    return this.router.forTenant(tenant, work);
  }

  async createImport(tenant: TenantContext, input: CreateImportInput): Promise<void> {
    if (input.orgId !== tenant.orgId || input.userId !== tenant.userId) throw new PermanentOrderImportError("import identity mismatch");
    await this.run(tenant, async (db) => {
      await db.query(
        `INSERT INTO order_imports (org_id,import_id,user_id,request_id,total_rows) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (org_id,import_id) DO NOTHING`,
        [tenant.orgId, input.importId, tenant.userId, input.requestId, input.totalRows],
      );
    });
  }

  async recordInvalidRow(tenant: TenantContext, importId: string, failure: ImportFailure): Promise<void> {
    await this.recordRowFailed(tenant, importId, failure, false);
  }

  async assertImportBelongsToTenant(tenant: TenantContext, importId: string): Promise<void> {
    await this.run(tenant, async (db) => {
      const found = await db.query(`SELECT 1 FROM order_imports WHERE ${ORG_SCOPE} AND import_id=$2`, [tenant.orgId, importId]);
      if (!found.rows.length) throw new PermanentOrderImportError("import not found");
    });
  }

  async recordRowSucceeded(tenant: TenantContext, importId: string, rowNumber: number): Promise<void> {
    await this.run(tenant, async (db) => {
      const completed = await db.query(
        `UPDATE order_import_processed SET accounted=true WHERE org_id=$1 AND import_id=$2 AND row_number=$3 AND accounted=false RETURNING 1`,
        [tenant.orgId, importId, rowNumber],
      );
      if (!completed.rows.length) {
        const exists = await db.query(`SELECT 1 FROM order_import_processed WHERE org_id=$1 AND import_id=$2 AND row_number=$3`, [tenant.orgId, importId, rowNumber]);
        if (!exists.rows.length) throw new Error("completed order row marker is missing");
      }
      await db.query(`DELETE FROM order_import_failures WHERE org_id=$1 AND import_id=$2 AND row_number=$3`, [tenant.orgId, importId, rowNumber]);
      await this.refreshProgress(db, tenant.orgId, importId);
    });
  }

  async recordRowFailed(tenant: TenantContext, importId: string, failure: ImportFailure, transient: boolean): Promise<void> {
    await this.run(tenant, async (db) => {
      await db.query(
        `INSERT INTO order_import_failures (org_id,import_id,row_number,reason,transient) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (org_id,import_id,row_number) DO UPDATE SET reason=EXCLUDED.reason, transient=EXCLUDED.transient`,
        [tenant.orgId, importId, failure.rowNumber, failure.reason.slice(0, 300), transient],
      );
      await this.refreshProgress(db, tenant.orgId, importId);
    });
  }

  private async refreshProgress(db: TxQueryable, orgId: string, importId: string): Promise<void> {
    const r = await db.query(
      `UPDATE order_imports i SET
         processed_rows=(SELECT count(*)::int FROM order_import_processed p WHERE p.org_id=i.org_id AND p.import_id=i.import_id AND p.accounted=true),
         failed_rows=(SELECT count(*)::int FROM order_import_failures f WHERE f.org_id=i.org_id AND f.import_id=i.import_id AND f.transient=false),
         status=CASE
           WHEN (SELECT count(*) FROM order_import_processed p WHERE p.org_id=i.org_id AND p.import_id=i.import_id AND p.accounted=true)
              + (SELECT count(*) FROM order_import_failures f WHERE f.org_id=i.org_id AND f.import_id=i.import_id AND f.transient=false) >= i.total_rows
           THEN CASE WHEN EXISTS (SELECT 1 FROM order_import_failures f WHERE f.org_id=i.org_id AND f.import_id=i.import_id AND f.transient=false) THEN 'completed_with_failures' ELSE 'completed' END
           ELSE 'processing' END,
         updated_at=now()
       WHERE i.org_id=$1 AND i.import_id=$2`, [orgId, importId],
    );
    if (!r.rowCount) throw new PermanentOrderImportError("import not found");
  }

  async getStatus(tenant: TenantContext, importId: string): Promise<ImportStatusView | null> {
    return this.run(tenant, async (db) => {
      const result = await db.query(
        `SELECT import_id,status,total_rows,processed_rows,failed_rows FROM order_imports WHERE ${ORG_SCOPE} AND import_id=$2`,
        [tenant.orgId, importId],
      );
      const row = result.rows[0] as { import_id: string; status: ImportStatus; total_rows: number; processed_rows: number; failed_rows: number } | undefined;
      if (!row) return null;
      const failureResult = await db.query(
        `SELECT row_number,reason FROM order_import_failures WHERE org_id=$1 AND import_id=$2 ORDER BY row_number LIMIT 20`,
        [tenant.orgId, importId],
      );
      return {
        importId: row.import_id, status: row.status, totalRows: Number(row.total_rows),
        processedRows: Number(row.processed_rows), failedRows: Number(row.failed_rows),
        finished: ["completed", "completed_with_failures", "failed"].includes(row.status),
        failures: failureResult.rows.map((f) => ({ rowNumber: Number(f.row_number), reason: String(f.reason) })),
      };
    });
  }
}
