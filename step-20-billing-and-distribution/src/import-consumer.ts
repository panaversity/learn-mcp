import type { Client } from "pg";
import { planStillAllowsWork } from "./billing";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { resolveTenantDatabase } from "./tenant-db";
import {
  importQueueMessageSchema,
  type ImportQueueMessage,
  type ImportRow
} from "./order-imports";
import { handleEventQueue } from "./event-consumer";
import { queueNames } from "./queue-names";

// Both roles may import: creating orders is a normal member action (the same
// as create_order); company administration is what needs admin.
const IMPORT_ALLOWED_ROLES = new Set(["admin", "member"]);

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PRICE_PATTERN = /^\d{1,8}(\.\d{1,2})?$/;
const DLQ_REASON = "Stopped after the queue's retries ran out. Fix the row and import it again.";

/** One-line, length-limited text stored for the user: never raw SQL or secrets. */
function cleanReason(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").trim().slice(0, 300);
}

/**
 * Why a row cannot be written, or null when it looks valid. Only value
 * problems are checked here; missing customers or products are checked
 * against the database in processRow.
 */
export function rowProblem(row: ImportRow): string | null {
  const parsedDate = DATE_PATTERN.test(row.orderDate) ? new Date(`${row.orderDate}T00:00:00Z`) : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== row.orderDate) {
    return cleanReason(`order_date "${row.orderDate}" is not a valid date (use YYYY-MM-DD)`);
  }
  if (!row.customerEmail.includes("@") || row.customerEmail.length > 320) {
    return cleanReason(`customer_email "${row.customerEmail}" is not a valid email`);
  }
  if (!row.productName.trim()) return "product_name is empty";
  if (row.productName.length > 200) {
    return "product_name is longer than 200 characters";
  }
  const quantity = Number(row.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10_000) {
    return cleanReason(`quantity "${row.quantity}" must be a whole number from 1 to 10000`);
  }
  if (!PRICE_PATTERN.test(row.unitPrice) || !Number.isFinite(Number(row.unitPrice))) {
    return cleanReason(`unit_price "${row.unitPrice}" must be a number like 19.99`);
  }
  return null;
}

/** The order a row creates: derived from the import and row, so retries collide. */
export function orderIdForRow(importId: string, rowNumber: number): string {
  return `${importId}-r${rowNumber}`;
}

async function recordRow(
  client: Client,
  message: ImportQueueMessage,
  row: ImportRow,
  status: "done" | "failed",
  reason: string | null,
  orderId: string | null
): Promise<void> {
  // ON CONFLICT DO NOTHING makes recording safe to repeat: the ledger's
  // primary key is the idempotency key.
  await client.query(
    `INSERT INTO public.import_rows (org_id, import_id, row_number, user_id, status, reason, order_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [message.tenant.orgId, message.importId, row.rowNumber, message.tenant.userId, status, reason, orderId]
  );
}

/** Mark the import finished once every row has a ledger entry. */
async function finishIfComplete(client: Client, orgId: string, importId: string): Promise<void> {
  await client.query(
    `UPDATE public.imports
     SET status = 'completed', completed_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status IN ('queued', 'processing')
       AND (SELECT count(*) FROM public.import_rows WHERE org_id = $1 AND import_id = $2) >= total_rows`,
    [orgId, importId]
  );
}

/**
 * Write the rows of one message. Runs in one transaction: either the whole
 * message commits (orders + ledger) or the message is retried. Each row checks
 * the ledger first, so a redelivered message changes nothing.
 */
async function processImportMessage(connectionString: string, message: ImportQueueMessage): Promise<void> {
  const { orgId, userId } = message.tenant;
  await forTenant({ orgId }, connectionString, async (client) => {
    // FOR UPDATE serializes messages of the same import that run at once.
    const imported = await client.query<{ status: string }>(
      "SELECT status FROM public.imports WHERE org_id = $1 AND import_id = $2 FOR UPDATE",
      [orgId, message.importId]
    );
    const status = imported.rows[0]?.status;
    // Unknown import (another company's ID, or deleted) and finished imports
    // are acknowledged without writing anything.
    if (!status || status === "refused" || status === "failed" || status === "completed") return;
    if (status === "queued") {
      await client.query(
        "UPDATE public.imports SET status = 'processing' WHERE org_id = $1 AND import_id = $2",
        [orgId, message.importId]
      );
    }

    for (const row of message.rows) {
      const seen = await client.query(
        "SELECT 1 FROM public.import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = $3",
        [orgId, message.importId, row.rowNumber]
      );
      if ((seen.rowCount ?? 0) > 0) continue;

      const problem = rowProblem(row);
      if (problem) {
        await recordRow(client, message, row, "failed", problem, null);
        continue;
      }

      const customer = await client.query<{ customer_id: string }>(
        "SELECT customer_id FROM public.customers WHERE org_id = $1 AND lower(email) = lower($2) LIMIT 1",
        [orgId, row.customerEmail]
      );
      if (!customer.rows[0]) {
        await recordRow(client, message, row, "failed", cleanReason(`unknown customer email "${row.customerEmail}"`), null);
        continue;
      }

      const product = await client.query<{ product_id: string }>(
        "SELECT product_id FROM public.products WHERE org_id = $1 AND lower(name) = lower($2) LIMIT 1",
        [orgId, row.productName]
      );
      if (!product.rows[0]) {
        await recordRow(client, message, row, "failed", cleanReason(`unknown product name "${row.productName}"`), null);
        continue;
      }

      const orderId = orderIdForRow(message.importId, row.rowNumber);
      // The import carries historical prices, so the CSV's unit_price is kept
      // (validated above), unlike create_order, which uses the catalog price.
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [orgId, orderId, customer.rows[0].customer_id, row.orderDate]
      );
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
         VALUES ($1, $2, 1, $3, $4, $5)
         ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
        [orgId, orderId, product.rows[0].product_id, Number(row.quantity), Number(row.unitPrice)]
      );
      await recordRow(client, message, row, "done", null, orderId);
    }

    await finishIfComplete(client, orgId, message.importId);
  });
}

/** Stop an import for good, recording why. Callers ack only after this succeeds. */
async function refuseImport(connectionString: string, message: ImportQueueMessage, why: string): Promise<void> {
  await forTenant({ orgId: message.tenant.orgId }, connectionString, async (client) => {
    await client.query(
      `UPDATE public.imports
       SET status = 'refused', refused_reason = $3, completed_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status IN ('queued', 'processing')`,
      [message.tenant.orgId, message.importId, cleanReason(`Import stopped: ${why}`)]
    );
  });
}

async function handleImportMessage(message: Message, env: Env): Promise<void> {
  const parsed = importQueueMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    // Poison message: nothing in it can be trusted, so it cannot be recorded
    // or retried into success.
    console.error("Discarding a malformed import message", {
      messageId: message.id,
      attempts: message.attempts,
      paths: parsed.error.issues.map((issue) => issue.path.join("."))
    });
    message.ack();
    return;
  }
  const importMessage = parsed.data;
  const { orgId, userId } = importMessage.tenant;

  const database = await resolveTenantDatabase(env, { orgId });
  if (!database) {
    console.error("No database configured for the import's company", { orgId, importId: importMessage.importId });
    message.ack();
    return;
  }

  // Authority at run time: work can run long after the tool call, so the
  // user's current membership and role are checked again right before writing.
  const membership = await env.AUTH_DB
    .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
    .bind(orgId, userId)
    .first<{ role: string }>();
  if (!membership || !IMPORT_ALLOWED_ROLES.has(membership.role)) {
    const why = membership
      ? `the user's role (${membership.role}) may no longer import orders`
      : "the user is no longer a member of this company";
    try {
      await refuseImport(database.connectionString, importMessage, why);
      message.ack();
    } catch (error) {
      console.error("Could not record the refusal; retrying", { importId: importMessage.importId, error: safePostgresErrorSummary(error) });
      message.retry();
    }
    return;
  }

  // Authority at run time: a cancellation or downgrade in Stripe lowers the
  // company's plan in Neon; stop the batch before writing any order rows.
  if (importMessage.minimumPlan) {
    const allowed = await planStillAllowsWork({
      orgId,
      databaseUrl: database.connectionString,
      minimumPlan: importMessage.minimumPlan
    });
    if (!allowed) {
      try {
        await refuseImport(database.connectionString, importMessage, "the company's plan was cancelled or downgraded while the import was queued");
        message.ack();
      } catch (error) {
        console.error("Could not record the refusal; retrying", { importId: importMessage.importId, error: safePostgresErrorSummary(error) });
        message.retry();
      }
      return;
    }
  }

  try {
    await processImportMessage(database.connectionString, importMessage);
    message.ack();
  } catch (error) {
    console.error("Import message failed; it will retry", {
      messageId: message.id,
      importId: importMessage.importId,
      batchNumber: importMessage.batchNumber,
      attempts: message.attempts,
      error: safePostgresErrorSummary(error)
    });
    message.retry();
  }
}

/**
 * Close out messages that ran out of retries.
 *
 * No person is behind a dead-letter message: it runs under the Worker's
 * service identity. Its least scope is recording the failure in the ledger of
 * the one import named in the validated envelope - it never writes orders and
 * never touches another company.
 */
async function handleDeadLetterMessage(message: Message, env: Env): Promise<void> {
  const parsed = importQueueMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    message.ack();
    return;
  }
  const importMessage = parsed.data;
  const { orgId } = importMessage.tenant;

  const database = await resolveTenantDatabase(env, { orgId });
  if (!database) {
    message.ack();
    return;
  }

  try {
    await forTenant({ orgId }, database.connectionString, async (client) => {
      const imported = await client.query<{ status: string }>(
        "SELECT status FROM public.imports WHERE org_id = $1 AND import_id = $2 FOR UPDATE",
        [orgId, importMessage.importId]
      );
      if (!imported.rows[0]) return;
      for (const row of importMessage.rows) {
        await recordRow(client, importMessage, row, "failed", DLQ_REASON, null);
      }
      // A refused import stays refused; one that merely ran out of retries is
      // closed so it does not wait forever.
      await finishIfComplete(client, orgId, importMessage.importId);
    });
    message.ack();
  } catch (error) {
    console.error("Dead-letter message failed; it will retry", { messageId: message.id, error: safePostgresErrorSummary(error) });
    message.retry();
  }
}

/**
 * The Worker's queue() entry point. The same Worker consumes both queues, so
 * the handler switches on the queue name: imports are written batch by batch,
 * and dead-lettered messages are closed out instead of waiting forever.
 */
export async function handleQueue(batch: MessageBatch, env: Env): Promise<void> {
  const queues = queueNames(env.DEPLOY_ENV);
  if (batch.queue === queues.events || batch.queue === queues.eventsDlq) {
    await handleEventQueue(batch, env);
    return;
  }
  if (batch.queue === queues.imports) {
    // Sequentially: each message opens its own transaction, and one slow
    // import must not open dozens of database connections at once.
    for (const message of batch.messages) await handleImportMessage(message, env);
    return;
  }
  if (batch.queue === queues.importsDlq) {
    for (const message of batch.messages) await handleDeadLetterMessage(message, env);
    return;
  }
  console.warn(`No handler for queue "${batch.queue}"; retrying its messages.`);
  batch.retryAll();
}

