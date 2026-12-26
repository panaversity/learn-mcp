import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCompanyBilling } from "./billing";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { readScope, writeScope } from "./scopes";
import { untrusted } from "./untrusted";
import { checkWriteLimit } from "./user-state";
import type { ToolTenantContext } from "./tenant";
import {
  ImportValidationError,
  MAX_CSV_CHARS,
  MAX_IMPORT_ROWS,
  buildImportMessages,
  parseImportCsv,
  type ImportQueueMessage
} from "./order-imports";
import { queueNames } from "./queue-names";
import { withSpan } from "./telemetry";
import { WIDGET_URIS } from "./widgets.generated";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

const bulkImportInput = z.object({
  csv: z.string().min(1).max(MAX_CSV_CHARS).describe(
    `The full CSV text including the header line. The header must be exactly order_date,customer_email,product_name,quantity,unit_price, with at most ${MAX_IMPORT_ROWS} order rows.`
  ),
  fileName: z.string().trim().min(1).max(120)
    .refine((name) => !/[\u0000-\u001f\u007f]/.test(name), "The file name must not contain control characters.")
    .optional().describe(
      "Optional file name shown in the import status, for example orders-2025.csv."
    )
}).strict();

const bulkImportOutput = z.object({
  importId: z.string(),
  fileName: z.string().nullable(),
  rowsQueued: z.number().int(),
  batchesQueued: z.number().int(),
  status: z.literal("queued")
});

const importStatuses = ["queued", "processing", "completed", "refused", "failed"] as const;

const importStatusInput = z.object({
  importId: z.string().trim().min(1).max(80).describe(
    "The import ID returned by bulk_import_orders, for example imp_1a2b...."
  )
}).strict();

const importStatusOutput = z.object({
  importId: z.string(),
  fileName: z.string().nullable(),
  status: z.enum(importStatuses),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  rowsPending: z.number().int(),
  finished: z.boolean(),
  refusedReason: z.string().nullable(),
  failures: z.array(z.object({ rowNumber: z.number().int().positive(), reason: z.string() })),
  moreFailures: z.number().int(),
  failureSummary: z.array(z.object({ reason: z.string(), count: z.number().int() }))
});

export function registerImportTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  orderImportsQueue: Queue<ImportQueueMessage>,
  userState: DurableObjectNamespace,
  deployEnv: string
): void {
  server.registerTool("bulk_import_orders", {
    title: "Bulk import orders from a CSV",
    description:
      "Use when the user has many orders to load from a CSV (a file of comma-separated rows) instead of entering them one by one. Checks the header and size, records the import, and queues the rows to be written in the background for the signed-in company. Returns an import ID at once: the work finishes later, so tell the user to check it with get_import_status. Never take a company or user from the CSV; they come from the signed-in account.",
    inputSchema: bulkImportInput,
    outputSchema: bulkImportOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ csv, fileName }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    let rows;
    try {
      rows = parseImportCsv(csv);
    } catch (error) {
      if (error instanceof ImportValidationError) return toolError(error.message);
      throw error;
    }

    const importId = `imp_${crypto.randomUUID()}`;
    const fileNameValue = fileName ?? null;
    const billing = await getCompanyBilling(tenant, databaseUrl);
    const messages = buildImportMessages(tenant, importId, rows, billing.planId);

    try {
      // The importer's record and the queued rows are both scoped to the
      // verified company: the row is written under row-level security and the
      // messages carry the tenant envelope.
      await forTenant(tenant, databaseUrl, async (client) => {
        await client.query(
          `INSERT INTO public.imports (org_id, import_id, user_id, file_name, status, total_rows, batches_queued)
           VALUES ($1, $2, $3, $4, 'queued', $5, $6)`,
          [tenant.orgId, importId, tenant.userId, fileNameValue, rows.length, messages.length]
        );
      });
      await withSpan(
        "queue.send_batch",
        {
          "messaging.system": "cloudflare_queues",
          "messaging.operation": "send",
          "messaging.destination.name": queueNames(deployEnv).imports,
          "messaging.batch.size": messages.length
        },
        () => orderImportsQueue.sendBatch(messages.map((body) => ({ body })))
      );
    } catch (error) {
      console.error("bulk_import_orders failed:", safePostgresErrorSummary(error));
      // Best effort: don't leave an import "queued" that will never run.
      await forTenant(tenant, databaseUrl, async (client) => {
        await client.query(
          `UPDATE public.imports
           SET status = 'failed', refused_reason = 'Could not queue the rows; import again.', completed_at = now()
           WHERE org_id = $1 AND import_id = $2`,
          [tenant.orgId, importId]
        );
      }).catch(() => undefined);
      return toolError("Could not queue the import right now. No orders were written; try again in a moment.");
    }

    return {
      content: [{
        type: "text",
        text: `Queued import ${importId}${fileNameValue ? ` (${fileNameValue})` : ""}: ${rows.length} order row(s) in ${messages.length} background batch(es). It finishes later; check it with get_import_status.`
      }],
      structuredContent: {
        importId,
        fileName: fileNameValue,
        rowsQueued: rows.length,
        batchesQueued: messages.length,
        status: "queued" as const
      }
    };
  });

  server.registerTool("get_import_status", {
    title: "Check a bulk import",
    description:
      "Use after bulk_import_orders to see how an import is going: rows written, rows failed with reasons, and whether it has finished. Only returns imports the signed-in user started in this company; it cannot read another company's or another user's import. Ask again later while the import is still running. Renders as an interactive report widget in MCP Apps clients and as text elsewhere.",
    inputSchema: importStatusInput,
    outputSchema: importStatusOutput,
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["report"] } }
  }, async ({ importId }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const data = await forTenant(tenant, databaseUrl, async (client) => {
        const imported = await client.query<{
          import_id: string;
          file_name: string | null;
          status: string;
          total_rows: number;
          refused_reason: string | null;
        }>(
          `SELECT import_id, file_name, status, total_rows, refused_reason
           FROM public.imports
           WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
          [tenant.orgId, importId, tenant.userId]
        );
        const importRow = imported.rows[0];
        if (!importRow) return null;
        const counts = await client.query<{ status: string; count: number }>(
          `SELECT status, count(*)::int AS count
           FROM public.import_rows
           WHERE org_id = $1 AND import_id = $2
           GROUP BY status`,
          [tenant.orgId, importId]
        );
        const failures = await client.query<{ row_number: number; reason: string | null }>(
          `SELECT row_number, reason
           FROM public.import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
           ORDER BY row_number
           LIMIT 5`,
          [tenant.orgId, importId]
        );
        const reasons = await client.query<{ reason: string; count: number }>(
          `SELECT coalesce(reason, 'no reason recorded') AS reason, count(*)::int AS count
           FROM public.import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
           GROUP BY 1
           ORDER BY count DESC, reason
           LIMIT 3`,
          [tenant.orgId, importId]
        );
        return { importRow, counts: counts.rows, failures: failures.rows, reasons: reasons.rows };
      });
      if (!data) return toolError(`Import ${importId} was not found. It must be one you started in this company.`);

      const rowsDone = data.counts.find((entry) => entry.status === "done")?.count ?? 0;
      const rowsFailed = data.counts.find((entry) => entry.status === "failed")?.count ?? 0;
      const totalRows = data.importRow.total_rows;
      const rowsPending = Math.max(0, totalRows - rowsDone - rowsFailed);
      const status = importStatuses.find((value) => value === data.importRow.status) ?? "failed";
      const finished =
        status === "completed" || status === "refused" || status === "failed" ||
        rowsDone + rowsFailed >= totalRows;
      const shown = data.failures.map((failure) => ({
        rowNumber: failure.row_number,
        reason: failure.reason ?? "no reason recorded"
      }));

      const structured = {
        importId: data.importRow.import_id,
        fileName: data.importRow.file_name,
        status,
        totalRows,
        rowsDone,
        rowsFailed,
        rowsPending,
        finished,
        refusedReason: data.importRow.refused_reason,
        failures: shown,
        moreFailures: Math.max(0, rowsFailed - shown.length),
        failureSummary: data.reasons
      };

      const lines = [
        `Import ${structured.importId}${structured.fileName ? ` (${untrusted("file name", structured.fileName)})` : ""}: ${status}. ` +
          `${rowsDone} done, ${rowsFailed} failed, ${rowsPending} pending of ${totalRows}. ` +
          (finished ? "It has finished." : "It is still running."),
        structured.refusedReason ? `Stopped: ${structured.refusedReason}` : ""
      ].filter(Boolean);
      if (rowsFailed > 0) {
        // Reasons come from CSV cells and row values: mark them as data.
        lines.push(untrusted("CSV import reasons", structured.failureSummary.map((group) => `${group.reason} (${group.count})`).join("; ")));
        if (shown.length > 0) lines.push(untrusted("CSV import failures", shown.map((failure) => `row ${failure.rowNumber}: ${failure.reason}`).join("\n")));
        if (structured.moreFailures > 0) lines.push(`...and ${structured.moreFailures} more failed row(s).`);
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("get_import_status failed:", safePostgresErrorSummary(error));
      return toolError("Could not read the import status right now. Try again shortly.");
    }
  });
}
