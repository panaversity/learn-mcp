import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { currentMemberRole, type ToolTenantContext } from "./tenant";
import { checkWriteLimit } from "./user-state";
import { writeScope, readScope } from "./scopes";
import { WIDGET_URIS } from "./widgets.generated";

export type InventoryImportMessage = {
  orgId: string; userId: string; requestId: string; importId: string;
  rowNumber: number; sku: string; quantity: number; unitCost: number;
  kind: "supplier_prices" | "stock_counts";
};

function csvRows(csv: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (ch === '"' && quoted && csv[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell.trim()); if (row.some(Boolean)) rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw new Error("CSV has an unclosed quoted field.");
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}

function parseCsv(csv: string): Array<{ sku: string; quantity: number; unitCost: number }> {
  if (csv.length > 1_000_000) throw new Error("CSV must be at most 1 MB.");
  const rows = csvRows(csv);
  if (rows[0]?.join(",").toLowerCase() !== "sku,quantity,unit_cost") throw new Error("CSV header must be exactly sku,quantity,unit_cost.");
  if (rows.length < 2 || rows.length > 501) throw new Error("CSV must contain 1 to 500 data rows.");
  return rows.slice(1).map((row, index) => {
    const [sku, q, cost] = row;
    const quantity = Number(q); const unitCost = Number(cost);
    if (!sku || sku.length > 120 || row.length !== 3 || !Number.isInteger(quantity) || quantity < 0 || quantity > 1_000_000 || !Number.isFinite(unitCost) || unitCost < 0 || unitCost > 1_000_000) {
      throw new Error(`CSV row ${index + 2} needs a SKU, a whole-number quantity, and a non-negative unit cost.`);
    }
    return { sku, quantity, unitCost };
  });
}

export function registerImportTools(server: McpServer, tenant: ToolTenantContext, databaseUrl: string | undefined, queue: Queue<InventoryImportMessage>, userState: DurableObjectNamespace): void {
  server.registerTool("bulk_import_inventory_csv", {
    title: "Import inventory CSV",
    description: "Queue a supplier price list or stock count CSV. Header: sku,quantity,unit_cost. The import runs in the background and reports row failures.",
    inputSchema: z.object({ csv: z.string().min(1).max(1_000_000), kind: z.enum(["supplier_prices", "stock_counts"]), fileName: z.string().max(120).optional() }).strict(),
    outputSchema: z.object({ importId: z.string(), status: z.literal("queued"), rows: z.number() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, scopeChallenge: writeScope
  }, async ({ csv, kind, fileName }) => {
    if (!databaseUrl) return { content: [{ type: "text" as const, text: "Inventory database is not configured." }], isError: true };
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return { content: [{ type: "text" as const, text: limited.message }], isError: true };
    let rows: ReturnType<typeof parseCsv>;
    try { rows = parseCsv(csv); } catch (error) { return { content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Invalid CSV." }], isError: true }; }
    const importId = `imp_${crypto.randomUUID()}`;
    try {
      await forTenant(tenant, databaseUrl, async (client) => {
        await client.query("INSERT INTO public.imports (org_id, import_id, user_id, request_id, kind, file_name, status, total_rows, batches_queued) VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$7)", [tenant.orgId, importId, tenant.userId, crypto.randomUUID(), kind, fileName ?? null, rows.length]);
      });
      for (let offset = 0; offset < rows.length; offset += 100) {
        await queue.sendBatch(rows.slice(offset, offset + 100).map((row, index) => {
          const rowNumber = offset + index + 1;
          return { body: { orgId: tenant.orgId, userId: tenant.userId, requestId: `${importId}:${rowNumber}`, importId, rowNumber, ...row, kind } };
        }));
      }
      return { content: [{ type: "text" as const, text: `Queued ${rows.length} row(s) as ${importId}. Check get_import_status for progress.` }], structuredContent: { importId, status: "queued" as const, rows: rows.length } };
    } catch (error) {
      console.error("bulk import queue failed", safePostgresErrorSummary(error));
      return { content: [{ type: "text" as const, text: "Could not queue this import. Please retry." }], isError: true };
    }
  });

  server.registerTool("get_import_status", {
    title: "Check inventory import",
    description: "Show progress and failed rows for an inventory import started by the signed-in user.",
    inputSchema: z.object({ importId: z.string().min(1).max(120) }).strict(),
    outputSchema: z.object({ importId: z.string(), status: z.string(), totalRows: z.number(), completedRows: z.number(), failedRows: z.number(), failures: z.array(z.object({ rowNumber: z.number(), reason: z.string() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS.report } }
  }, async ({ importId }) => {
    if (!databaseUrl) return { content: [{ type: "text" as const, text: "Inventory database is not configured." }], isError: true };
    const result = await forTenant(tenant, databaseUrl, async (client) => {
      const row = await client.query("SELECT status,total_rows FROM public.imports WHERE org_id=$1 AND import_id=$2 AND user_id=$3", [tenant.orgId, importId, tenant.userId]);
      if (!row.rows[0]) return null;
      const fail = await client.query("SELECT row_number, reason FROM public.import_rows WHERE org_id=$1 AND import_id=$2 AND status='failed' ORDER BY row_number LIMIT 100", [tenant.orgId, importId]);
      const counts = await client.query("SELECT count(*) FILTER (WHERE status='done')::int AS completed, count(*) FILTER (WHERE status='failed')::int AS failed FROM public.import_rows WHERE org_id=$1 AND import_id=$2", [tenant.orgId, importId]);
      return { importId, status: row.rows[0].status as string, totalRows: Number(row.rows[0].total_rows), completedRows: Number(counts.rows[0]?.completed ?? 0), failedRows: Number(counts.rows[0]?.failed ?? 0), failures: fail.rows.map((r) => ({ rowNumber: Number(r.row_number), reason: String(r.reason ?? "Row failed") })) };
    });
    if (!result) return { content: [{ type: "text" as const, text: "Import not found for this user." }], isError: true };
    return { content: [{ type: "text" as const, text: `${result.status}: ${result.completedRows}/${result.totalRows} completed; ${result.failedRows} failed.` }], structuredContent: result };
  });
}

export async function handleInventoryImportQueue(batch: MessageBatch<InventoryImportMessage>, env: { AUTH_DB: D1Database; HYPERDRIVE: { connectionString: string } }): Promise<void> {
  for (const message of batch.messages) {
    const item = message.body;
    try {
      const role = await currentMemberRole(env.AUTH_DB, item.orgId, item.userId);
      let reason: string | null = role ? null : "Importing user's company membership was removed.";
      if (!reason && role !== "staff" && role !== "manager" && role !== "owner") reason = "Importing user no longer has a permitted role.";
      await forTenant({ orgId: item.orgId }, env.HYPERDRIVE.connectionString, async (client) => {
        // Serialize rows for this import and commit the change with its result.
        const parent = await client.query("SELECT total_rows FROM public.imports WHERE org_id=$1 AND import_id=$2 AND user_id=$3 FOR UPDATE", [item.orgId,item.importId,item.userId]);
        if (!parent.rows[0]) return;
        const prior = await client.query("SELECT 1 FROM public.import_rows WHERE org_id=$1 AND import_id=$2 AND row_number=$3", [item.orgId,item.importId,item.rowNumber]);
        if (prior.rows.length) return;
        let recordId: string | null = null;
        if (!reason) {
          const product = await client.query("SELECT product_id, unit_cost FROM public.products WHERE org_id=$1 AND sku=$2", [item.orgId, item.sku]);
          if (!product.rows[0]) reason = "SKU was not found in this company.";
          else if (item.kind === "supplier_prices") {
            const productId = String(product.rows[0].product_id); recordId = productId;
            await client.query("UPDATE public.products SET unit_cost=$3 WHERE org_id=$1 AND product_id=$2", [item.orgId, productId, item.unitCost]);
          } else {
            const productId = String(product.rows[0].product_id); recordId = productId;
            const location = await client.query("SELECT location_id FROM public.locations WHERE org_id=$1 ORDER BY location_id LIMIT 1", [item.orgId]);
            if (!location.rows[0]) reason = "Company has no stock location.";
            else {
            const locationId = String(location.rows[0].location_id);
            const old = await client.query("SELECT on_hand FROM public.stock_levels WHERE org_id=$1 AND product_id=$2 AND location_id=$3 FOR UPDATE", [item.orgId, productId, locationId]);
            const delta = item.quantity - Number(old.rows[0]?.on_hand ?? 0);
            await client.query("INSERT INTO public.stock_levels (org_id,product_id,location_id,on_hand,updated_at) VALUES ($1,$2,$3,$4,now()) ON CONFLICT (org_id,product_id,location_id) DO UPDATE SET on_hand=EXCLUDED.on_hand,updated_at=now()", [item.orgId, productId, locationId, item.quantity]);
            if (delta !== 0) await client.query("INSERT INTO public.stock_movements (org_id,movement_id,product_id,location_id,delta,reason,note,actor_user_id,occurred_at) VALUES ($1,$2,$3,$4,$5,'adjustment',$6,$7,now())", [item.orgId, `mov_${crypto.randomUUID().slice(0,12)}`, productId, locationId, delta, `CSV import ${item.importId}`, item.userId]);
            }
          }
        }
        await client.query("INSERT INTO public.import_rows (org_id,import_id,row_number,user_id,status,reason,record_id) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (org_id,import_id,row_number) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,record_id=EXCLUDED.record_id,processed_at=now()", [item.orgId,item.importId,item.rowNumber,item.userId,reason ? "failed" : "done",reason,recordId]);
        const counts = await client.query("SELECT count(*)::int AS finished,count(*) FILTER (WHERE status='failed')::int AS failed FROM public.import_rows WHERE org_id=$1 AND import_id=$2", [item.orgId,item.importId]);
        const count = counts.rows[0];
        await client.query("UPDATE public.imports SET status=CASE WHEN $3 >= total_rows THEN CASE WHEN $4 > 0 THEN 'failed' ELSE 'completed' END ELSE 'processing' END, updated_at=now(), completed_at=CASE WHEN $3 >= total_rows THEN now() ELSE NULL END WHERE org_id=$1 AND import_id=$2", [item.orgId,item.importId,Number(count.finished),Number(count.failed)]);
      });
      message.ack();
    } catch { message.retry(); }
  }
}
