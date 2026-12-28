import type { TxQueryable } from "../sales/db.js";
import type { TenantContext } from "../tenant/tenant.js";
import type { OrderImportRow } from "./order-import-message.js";

export type ImportStatus = "pending" | "processing" | "completed" | "completed_with_failures" | "failed";

export interface ImportFailure {
  rowNumber: number;
  reason: string;
}

export interface ImportStatusView {
  importId: string;
  status: ImportStatus;
  totalRows: number;
  processedRows: number;
  failedRows: number;
  finished: boolean;
  failures: ImportFailure[];
}

export interface CreateImportInput {
  importId: string;
  orgId: string;
  userId: string;
  requestId: string;
  totalRows: number;
}

/** Tenant-scoped PostgreSQL persistence boundary for import status and per-row outcomes. */
export interface OrderImportStore {
  createImport(tenant: TenantContext, input: CreateImportInput): Promise<void>;
  recordInvalidRow(tenant: TenantContext, importId: string, failure: ImportFailure): Promise<void>;
  assertImportBelongsToTenant(tenant: TenantContext, importId: string): Promise<void>;
  /** Stop a user's import after their authority is revoked; preserve rows already completed. */
  refuseImport(tenant: TenantContext, importId: string, reason: string): Promise<void>;
  /** Pass the active transaction when recording success beside the order write. */
  recordRowSucceeded(tenant: TenantContext, importId: string, rowNumber: number, db?: TxQueryable): Promise<void>;
  recordRowFailed(tenant: TenantContext, importId: string, failure: ImportFailure, transient: boolean): Promise<void>;
  getStatus(tenant: TenantContext, importId: string): Promise<ImportStatusView | null>;
}

/** Per-row writer boundary. `writeOnce` must be idempotent using `idempotencyKey`. */
export interface OrderWriter {
  writeOnce(
    db: TxQueryable,
    tenant: TenantContext,
    row: OrderImportRow,
    idempotencyKey: string,
    importId: string,
  ): Promise<void>;
}

/** Small tenant-router surface used by producer/consumer code. */
export interface OrderImportRouter {
  forTenant<T>(ctx: TenantContext, fn: (db: TxQueryable) => Promise<T>): Promise<T>;
}
