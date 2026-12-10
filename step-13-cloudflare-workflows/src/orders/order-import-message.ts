import { z } from "zod";

export const ORDER_IMPORT_MESSAGE_KIND = "stockroom.order-import" as const;
export const ORDER_IMPORT_MESSAGE_VERSION = 1 as const;
export const MAX_ORDER_IMPORT_ID_CHARS = 200;
export const MAX_ORDER_IMPORT_BATCH_ROWS = 50;
// Public name used by the CSV importer and its tests; keep one source of truth.
export const ORDER_IMPORT_BATCH_SIZE = MAX_ORDER_IMPORT_BATCH_ROWS;

const TenantIdSchema = z.string().trim().min(1).max(MAX_ORDER_IMPORT_ID_CHARS);
const RequestIdSchema = z.string().trim().min(1).max(MAX_ORDER_IMPORT_ID_CHARS);
const ImportIdSchema = z.string().trim().min(1).max(MAX_ORDER_IMPORT_ID_CHARS);

export const OrderImportRowSchema = z.object({
  rowNumber: z.number().int().min(1).max(10_001),
  customerId: z.string().min(1).max(200),
  productId: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(1_000),
}).strict();

export const OrderImportMessageSchema = z.object({
  kind: z.literal(ORDER_IMPORT_MESSAGE_KIND),
  version: z.literal(ORDER_IMPORT_MESSAGE_VERSION),
  orgId: TenantIdSchema,
  userId: TenantIdSchema,
  requestId: RequestIdSchema,
  importId: ImportIdSchema,
  batchNumber: z.number().int().min(1),
  rows: z.array(OrderImportRowSchema).min(1).max(MAX_ORDER_IMPORT_BATCH_ROWS),
}).strict();

export type OrderImportRow = z.infer<typeof OrderImportRowSchema>;
export type OrderImportMessage = z.infer<typeof OrderImportMessageSchema>;

export function makeIdempotencyKey(orgId: string, importId: string, rowNumber: number): string {
  return JSON.stringify([orgId, importId, rowNumber]);
}

export function parseOrderImportMessage(value: unknown): OrderImportMessage | null {
  const parsed = OrderImportMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface CreateOrderImportMessageInput {
  orgId: string;
  userId: string;
  requestId: string;
  importId: string;
  batchNumber: number;
  rows: readonly OrderImportRow[];
}

export function createOrderImportMessage(input: CreateOrderImportMessageInput): OrderImportMessage {
  const message: OrderImportMessage = {
    kind: ORDER_IMPORT_MESSAGE_KIND,
    version: ORDER_IMPORT_MESSAGE_VERSION,
    orgId: input.orgId,
    userId: input.userId,
    requestId: input.requestId,
    importId: input.importId,
    batchNumber: input.batchNumber,
    rows: input.rows.map((row) => ({ ...row })),
  };
  return OrderImportMessageSchema.parse(message);
}
