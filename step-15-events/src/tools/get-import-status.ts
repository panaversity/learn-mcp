import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";
import { withErrorHandling } from "./errors";

/**
 * Step 12: get_import_status. bulk_import_orders answers at once and the
 * queue consumer works in the background, so this is how the model (and the
 * user) find out how an import is going, and which rows failed and why.
 *
 * Only the signed-in user's OWN imports in their current company: row-level
 * security limits it to the company, and `started_by = <user>` to the user.
 * The response stays small however big the import: counts, a count per
 * failure reason, and at most MAX_FAILED_ROWS failed rows.
 */

const MAX_FAILED_ROWS = 10;
const RECENT_IMPORTS = 5;

const inputSchema = z.object({
  import_id: z
    .uuid("import_id must be the id bulk_import_orders returned, like 3f2b8c1e-....")
    .optional()
    .describe("The import_id that bulk_import_orders returned. Leave it out to list your 5 most recent imports instead."),
});
type Input = z.infer<typeof inputSchema>;

const importSchema = z.object({
  import_id: z.string(),
  file_name: z.string().nullable(),
  started_at: z.string(),
  status: z.enum(["running", "finished", "refused", "failed"]),
  status_reason: z.string().nullable(),
  finished: z.boolean(),
  rows_total: z.number(),
  rows_imported: z.number(),
  rows_failed: z.number(),
  rows_pending: z.number(),
  orders_created: z.number(),
});
const outputSchema = z.object({
  imports: z.array(importSchema),
  // Only when one import_id was asked for:
  failures_by_reason: z.array(z.object({ reason: z.string(), rows: z.number() })).optional(),
  failed_rows: z.array(z.object({ row: z.number(), reason: z.string() })).optional(),
  failed_rows_not_shown: z.number().optional(),
});
type ImportSummary = z.infer<typeof importSchema>;

export function registerGetImportStatus(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "get_import_status",
    {
      title: "Check a bulk order import",
      description:
        "Report how a bulk order import (started with bulk_import_orders) is going: rows imported, rows failed, rows still waiting, and whether it is finished. " +
        `With an import_id it also lists up to ${MAX_FAILED_ROWS} failed rows (CSV row numbers, counting the first row after the header as 1) with the reason each failed, plus how many rows failed for each kind of reason, so tell the user which rows to fix. ` +
        `Without an import_id it lists your ${RECENT_IMPORTS} most recent imports. Shows only imports you started in your current company. ` +
        "An import usually finishes within a minute; if it is still running, wait a little before checking again rather than checking repeatedly. Status refused means it was stopped because you may no longer import orders.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("get_import_status", async ({ import_id }: Input) => {
      const result = await forTenant(
        { tenant, databaseUrl },
        async (db) => {
          const { rows: imports } = await db.query<ImportSummary>(
            `select i.import_id::text, i.file_name, to_char(i.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
                    i.status, i.status_reason, i.status <> 'running' as finished, i.rows_total,
                    count(r.*) filter (where r.status = 'imported')::int as rows_imported,
                    count(r.*) filter (where r.status = 'failed')::int as rows_failed,
                    (i.rows_total - count(r.*))::int as rows_pending,
                    count(distinct r.order_number)::int as orders_created
             from imports i
             left join import_rows r on r.org_id = i.org_id and r.import_id = i.import_id
             where i.org_id = $1 and i.started_by = $2 and ($3::uuid is null or i.import_id = $3::uuid)
             group by i.org_id, i.import_id
             order by i.created_at desc
             limit $4`,
            [tenant.orgId, tenant.userId, import_id ?? null, RECENT_IMPORTS],
          );
          if (!import_id || imports.length === 0) return { imports };

          const { rows: byReason } = await db.query<{ reason: string; rows: number }>(
            `select coalesce(reason, 'No reason recorded') as reason, count(*)::int as rows from import_rows
             where org_id = $1 and import_id = $2 and status = 'failed'
             group by 1 order by 2 desc, 1 limit 10`,
            [tenant.orgId, import_id],
          );
          const { rows: failed } = await db.query<{ row: number; reason: string }>(
            `select row_number as row, coalesce(reason, 'No reason recorded') as reason from import_rows
             where org_id = $1 and import_id = $2 and status = 'failed'
             order by row_number limit $3`,
            [tenant.orgId, import_id, MAX_FAILED_ROWS],
          );
          return { imports, failures_by_reason: byReason, failed_rows: failed, failed_rows_not_shown: Math.max(0, imports[0]!.rows_failed - failed.length) };
        },
        { readOnly: true },
      );

      if (result.imports.length === 0) {
        return {
          content: [{ type: "text", text: import_id
            ? `No import ${import_id} that you started in ${tenant.orgName}. Check the id, or call get_import_status with no import_id to list your recent imports.`
            : `You haven't started any imports in ${tenant.orgName}.` }],
          structuredContent: { imports: [] },
        };
      }
      return { content: [{ type: "text", text: describe(result) }], structuredContent: result };
    }),
  );
}

/** A short text summary for the model; the details are in structuredContent. */
function describe(result: { imports: ImportSummary[]; failed_rows?: { row: number; reason: string }[]; failed_rows_not_shown?: number }): string {
  const lines = result.imports.map((i) => {
    const state =
      i.status === "running" ? `still running (${i.rows_pending} rows waiting)`
      : i.status === "finished" ? "finished"
      : `${i.status}: ${i.status_reason ?? "no reason recorded"}`;
    return `Import ${i.import_id}${i.file_name ? ` (${i.file_name})` : ""}, started ${i.started_at}: ${state}. ${i.rows_imported} of ${i.rows_total} rows imported into ${i.orders_created} orders, ${i.rows_failed} failed.`;
  });
  if (result.failed_rows?.length) {
    lines.push("Failed rows:", ...result.failed_rows.map((f) => `  row ${f.row}: ${f.reason}`));
    if (result.failed_rows_not_shown) lines.push(`  ...and ${result.failed_rows_not_shown} more failed rows (see failures_by_reason for the counts per reason).`);
  }
  return lines.join("\n");
}
