import { z } from "zod";
import { isTenantEnvelope, type TenantEnvelope } from "../tenant";
import type { CsvRow } from "./csv";

/**
 * Step 12: one message on the order-imports queue. The producer
 * (bulk_import_orders) builds it, and the consumer reads it back and checks it
 * with this same schema before trusting anything in it.
 *
 *   v        the message format's version, so a later change can't be misread
 *   tenant   the tenant envelope (company, user, request), from the verified
 *            token of the request that started the import, never from the CSV
 *   importId which import the rows belong to
 *   batch    this message's number within the import (1, 2, ...), for logs
 *   rows     up to 50 CSV rows, each with its row number, never splitting an order
 */
export const IMPORT_MESSAGE_VERSION = 1;
/** Rows per message. 50 rows of a few hundred bytes stay far below a message's 128 KB limit. */
export const ROWS_PER_MESSAGE = 50;

// The raw text of each column (csv.ts cuts a field at 301 characters, so the
// consumer can still report "too long"). Values are validated by the consumer.
const field = z.string().max(301);
const rowSchema = z.object({
  row: z.number().int().min(1).max(1000),
  order_ref: field,
  order_date: field,
  customer_email: field,
  product: field,
  quantity: field,
}) satisfies z.ZodType<CsvRow>;

export const importMessageSchema = z.object({
  v: z.literal(IMPORT_MESSAGE_VERSION),
  tenant: z.custom<TenantEnvelope>(isTenantEnvelope, "a valid tenant envelope"),
  importId: z.uuid(),
  batch: z.number().int().min(1).max(1000),
  rows: z.array(rowSchema).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;
