import { withSpan } from "../observability/spans";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { batchRows, CSV_COLUMNS, CsvProblem, MAX_CSV_CHARS, MAX_ROWS, readOrderCsv, type CsvRow } from "../imports/csv";
import { IMPORTS_QUEUE } from "../imports/consumer";
import { IMPORT_MESSAGE_VERSION, ROWS_PER_MESSAGE, type ImportMessage } from "../imports/messages";
import { createImport, finishIfComplete, recordFailedRows } from "../imports/store";
import { confirmationInput, splitConfirmation, type Confirmations } from "../security/confirmations";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { adminOnly, toolError, withErrorHandling } from "./errors";

/**
 * Step 12: bulk_import_orders, the queue's PRODUCER.
 *
 * Importing hundreds of orders in one tool call would take too long and could
 * stop halfway. Instead this tool only checks the file's shape, records the
 * import in Neon and puts the rows on the order-imports queue, then answers
 * at once with an import ID. The Worker's queue consumer (src/imports/consumer.ts)
 * writes the orders in the background; get_import_status reports progress.
 */

const inputSchema = z.object({
  csv: z
    .string()
    .min(1, "csv is empty.")
    .max(MAX_CSV_CHARS, `csv can be at most ${MAX_CSV_CHARS.toLocaleString("en-US")} characters. Split the file into smaller imports.`)
    .describe(
      `The CSV file's full text: a header line, then one line per order line. Columns (any order): ${CSV_COLUMNS.join(",")}. ` +
        "Lines with the same order_ref become one order. order_date is YYYY-MM-DD; customer_email and product must already exist in the company; quantity is a whole number from 1 to 10,000. " +
        `At most ${MAX_ROWS.toLocaleString("en-US")} rows. Pass the user's file exactly as given: don't fix, reorder or drop rows, because bad rows are reported back by row number.`,
    ),
  file_name: z.string().trim().min(1).max(100).optional().describe("The file's name, if the user gave one, so the import is easy to recognise later."),
  // Step 16: the two-call confirmation fields (src/security/confirmations.ts).
  ...confirmationInput,
});
type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  import_id: z.string(),
  status: z.enum(["running", "finished", "failed"]),
  rows: z.number(),
  orders: z.number(),
  messages_queued: z.number(),
  rows_not_queued: z.number(),
});

/** sendBatch takes at most 100 messages and 256 KB per call; stay under both. */
const MAX_MESSAGES_PER_SEND = 100;
const MAX_BYTES_PER_SEND = 200_000;

export function registerBulkImportOrders(server: McpServer, queue: Queue, databaseUrl: string, tenant: TenantContext, confirmations: Confirmations): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from a CSV file",
      description:
        "Start a background import of many past orders from CSV text (admins only). Use it when the user gives you a CSV or spreadsheet of orders to load, not for one or two orders (use open_order_form or create_order for those). " +
        "It checks the header and size, then answers within seconds with an import_id while the rows are imported in the background, usually within a minute. " +
        "Then call get_import_status with that import_id to report progress and any failed rows (with row numbers and reasons) to the user. " +
        "Each call starts a NEW import: never call it again for the same file, even if it seems slow; check get_import_status instead. " +
        "Rows with an unknown customer or product, a bad date or quantity are skipped and reported, not guessed. It can't create customers or products. " +
        "Imported orders can't be removed, so the user is asked to confirm by typing IMPORT; if this answers \"Confirmation needed\", follow its instructions.",
      inputSchema,
      outputSchema,
      // It adds orders and never changes or removes existing ones (not
      // destructive), but each call starts another import, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling(
      "bulk_import_orders",
      async (input: Input, ctx?: ServerContext) => {
        const { args, answer } = splitConfirmation(input);
        const { csv, file_name } = args;
        // A bulk import writes hundreds of orders at once, so only admins may start one.
        const forbidden = adminOnly(tenant, "import orders in bulk");
        if (forbidden) return forbidden;

        let rows: CsvRow[];
        try {
          rows = readOrderCsv(csv);
        } catch (error) {
          if (error instanceof CsvProblem) return toolError(error.message);
          throw error;
        }

        const orders = new Set(rows.map((r) => r.order_ref || `row:${r.row}`)).size;

        // Step 16 (SECURITY.md R2): hundreds of orders that no tool can remove,
        // so the user confirms the size first. The whole CSV is sealed (its
        // hash), so a confirmation for one file can't import another.
        const gate = await confirmations.confirm(ctx, {
          tool: "bulk_import_orders",
          args,
          summary: `This imports ${rows.length} ${rows.length === 1 ? "row" : "rows"} as up to ${orders} ${orders === 1 ? "order" : "orders"} into ${tenant.orgName}${file_name ? ` from ${file_name}` : ""}. Imported orders can't be removed afterwards.`,
          expect: "IMPORT",
          expectLabel: "the word IMPORT",
          answer,
        });
        if (gate) return gate;

        const importId = crypto.randomUUID();
        const envelope = tenantEnvelope(tenant);
        const messages: ImportMessage[] = batchRows(rows, ROWS_PER_MESSAGE).map((batch, i) => ({
          v: IMPORT_MESSAGE_VERSION,
          tenant: envelope,
          importId,
          batch: i + 1,
          rows: batch,
        }));

        // Record the import BEFORE sending anything, so the consumer always
        // finds it (a message can be consumed within milliseconds of sending).
        await forTenant({ tenant, databaseUrl }, (db) =>
          createImport(db, { orgId: tenant.orgId, importId, startedBy: tenant.userId, requestId: tenant.requestId, fileName: file_name ?? null, rowsTotal: rows.length }),
        );

        const { sent, unsent } = await sendAll(queue, messages);
        const rowsNotQueued = unsent.flatMap((m) => m.rows);
        if (rowsNotQueued.length > 0) {
          // Some messages never reached the queue. Record their rows as failed
          // now, so the import can still finish (and say why), instead of
          // waiting forever for rows that will never arrive.
          console.error(JSON.stringify({ event: "import_send_failed", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, import_id: importId, messages_unsent: unsent.length }));
          await forTenant({ tenant, databaseUrl }, async (db) => {
            await recordFailedRows(db, tenant.orgId, importId, rowsNotQueued.map((r) => ({ row: r.row, reason: "Not imported: the server couldn't queue this row. Import these rows again." })));
            await finishIfComplete(db, tenant.orgId, importId);
          });
        }
        console.log(JSON.stringify({ event: "import_started", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, import_id: importId, rows: rows.length, messages: messages.length, messages_unsent: unsent.length }));

        if (sent === 0) {
          return toolError(
            `The import couldn't be started: the server couldn't queue any of its ${rows.length} rows, so nothing was imported (import ${importId} is recorded as finished with every row failed). Try again in a minute; if it keeps failing, tell the user imports are unavailable right now.`,
          );
        }
        const result = {
          import_id: importId,
          status: "running" as const,
          rows: rows.length,
          orders,
          messages_queued: sent,
          rows_not_queued: rowsNotQueued.length,
        };
        const text =
          `Import ${importId} started: ${rows.length} rows (${orders} orders) queued in ${sent} batches. They are imported in the background, usually within a minute. ` +
          (rowsNotQueued.length ? `${rowsNotQueued.length} rows couldn't be queued and are recorded as failed. ` : "") +
          `Call get_import_status with import_id "${importId}" to see progress and any failed rows.`;
        return { content: [{ type: "text", text }], structuredContent: result };
      },
      { writes: true, scope: SCOPE.admin, tenant, checkWith: "get_import_status (with no import_id, to list your recent imports)" },
    ),
  );
}

/**
 * Sends the messages in as few sendBatch calls as the limits allow. If a call
 * fails, the messages it carried (and any after it) are returned as unsent; the
 * ones already sent stay on the queue and are imported normally.
 */
async function sendAll(queue: Queue, messages: readonly ImportMessage[]): Promise<{ sent: number; unsent: ImportMessage[] }> {
  let sent = 0;
  let chunk: ImportMessage[] = [];
  let bytes = 0;
  const flush = async () => {
    if (chunk.length === 0) return;
    const batch = chunk;
    // Step 17: a span per batch, with its size (the queue is not named in the auto span).
    await withSpan("queue.send imports", { "messaging.destination.name": IMPORTS_QUEUE, "messaging.batch.message_count": batch.length }, () =>
      queue.sendBatch(batch.map((body) => ({ body, contentType: "json" as const }))),
    );
    sent += chunk.length;
    chunk = [];
    bytes = 0;
  };
  try {
    for (const message of messages) {
      // Bytes, not characters: a name like "Café" takes more bytes than letters.
      const size = new TextEncoder().encode(JSON.stringify(message)).length;
      if (chunk.length === MAX_MESSAGES_PER_SEND || bytes + size > MAX_BYTES_PER_SEND) await flush();
      chunk.push(message);
      bytes += size;
    }
    await flush();
    return { sent, unsent: [] };
  } catch (error) {
    console.error(JSON.stringify({ event: "queue_send_error", code: error instanceof Error ? error.name : "unknown" }));
    return { sent, unsent: messages.slice(sent) };
  }
}
