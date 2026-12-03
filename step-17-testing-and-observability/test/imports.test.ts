import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import {
  CLAIM_IMPORT_ROW_SQL,
  COUNT_IMPORT_ROWS_SQL,
  FINISH_IMPORT_ROW_SQL,
  FINISH_IMPORT_SQL,
  IMPORT_BY_ID_SQL,
  IMPORT_FAILURES_SQL,
  IMPORT_FOR_CONSUMER_SQL,
  INSERT_IMPORT_SQL,
  LATEST_IMPORT_SQL,
  MARK_RUNNING_SQL,
  MAX_IMPORT_CHARS,
  MAX_IMPORT_ROWS,
  REFUSE_IMPORT_SQL,
  ROWS_PER_MESSAGE,
  UPDATE_IMPORT_COUNTS_SQL,
  type ImportMessage,
  parseImportCsv,
  processImportMessage,
} from "../src/imports";
import {
  CUSTOMER_EXISTS_SQL,
  INSERT_ORDER_LINE_SQL,
  INSERT_ORDER_SQL,
  NEW_ORDER_ID_SQL,
  ORDER_TOTALS_SQL,
} from "../src/orders";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";
import { COUNT_IMPORT_FAILURES_SQL } from "../src/imports";

/**
 * Step 12: the queue, on the two sides that matter.
 *
 * - **The producer** validates the CSV and puts work on the queue. Tested
 *   through the real `/mcp` handler, with a stub queue, so the tool list, the
 *   envelope and the batching are the real code.
 * - **The consumer** writes rows idempotently, records failed rows with reasons,
 *   and refuses work when the person who started it is no longer allowed to
 *   import. Tested by calling `processImportMessage` with a fake database that
 *   behaves like the `imports` / `import_rows` tables.
 */

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

const CSV_HEADER = "row,customer_id,product_id,quantity,order_date";

const csvLines = (count: number): string =>
  [CSV_HEADER, ...Array.from({ length: count }, (_, index) => `${index + 1},C1,heater-1,2,2026-01-31`)].join("\n");

/** ---------------------------------------------------------------------------
 * The producer: CSV parsing
 * ------------------------------------------------------------------------- */

describe("parseImportCsv", () => {
  it("accepts the header in any order and reads quoted commas", () => {
    const parsed = parseImportCsv(
      [
        "customer_id,row,quantity,product_id,order_date",
        '"Mul, Lahore",7,3,heater-1,2026-02-01',
      ].join("\n"),
    );

    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      row_no: 7,
      customer_id: "Mul, Lahore",
      product_id: "heater-1",
      quantity: 3,
      order_date: "2026-02-01",
      error: null,
    });
  });

  it("keeps a structurally bad row, with the reason, instead of dropping it", () => {
    const parsed = parseImportCsv(
      [CSV_HEADER, "1,C1,heater-1,0,", "2,,ladder-1,4,31-01-2026"].join("\n"),
    );

    expect(parsed.rows[0]?.error).toContain("quantity must be a whole number from 1 to 1000");
    expect(parsed.rows[1]?.error).toContain("customer_id is empty");
    expect(parsed.rows[1]?.error).toContain("order_date must be YYYY-MM-DD");
  });

  it("refuses a missing column, an unknown column and duplicate row numbers", () => {
    expect(() => parseImportCsv("row,customer_id,quantity\n1,C1,2")).toThrow(/missing "product_id"/);
    expect(() => parseImportCsv(`${CSV_HEADER},notes\n1,C1,heater-1,2,,x`)).toThrow(/unknown column/);
    expect(() => parseImportCsv([CSV_HEADER, "1,C1,heater-1,2,", "1,C1,fan-1,2,"].join("\n"))).toThrow(
      /Two rows use the row number 1/,
    );
  });

  it("refuses an empty file and more rows than one tool call may carry", () => {
    expect(() => parseImportCsv("   ")).toThrow(/The CSV is empty/);
    expect(() => parseImportCsv("a".repeat(MAX_IMPORT_CHARS + 1))).toThrow(/at most/);

    const tooMany = [CSV_HEADER, ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `${i + 1},C1,P1,1,`)];
    expect(() => parseImportCsv(tooMany.join("\n"))).toThrow(/at most 500 per import/);
  });

  it("splits rows into messages of fifty", () => {
    const parsed = parseImportCsv(csvLines(120));

    expect(parsed.batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(parsed.batches[0]?.[0]?.row_no).toBe(1);
    expect(parsed.batches[2]?.[0]?.row_no).toBe(101);
  });
});

/** ---------------------------------------------------------------------------
 * The consumer
 * ------------------------------------------------------------------------- */

type ImportRecord = {
  import_id: string;
  created_by: string;
  status: string;
  total_rows: number;
  batch_count: number;
  done_rows: number;
  failed_rows: number;
  refusal_reason: string | null;
};

/**
 * A database that behaves like the two import tables, and the order statements
 * `saveOrder` uses, so the consumer's decisions can be checked without Neon.
 */
function importDb(options: { totalRows?: number; missingCustomer?: string; missing?: boolean } = {}) {
  const calls: { text: string; params: unknown[] }[] = [];
  const rows = new Map<number, { status: string; order_id: string | null; reason: string | null }>();
  let orders = 0;
  let lastOrderId = "";

  const record: ImportRecord = {
    import_id: "imp-1",
    created_by: identity.userId,
    status: "queued",
    total_rows: options.totalRows ?? 2,
    batch_count: 1,
    done_rows: 0,
    failed_rows: 0,
    refusal_reason: null,
  };

  const db: Database = {
    async forTenant(orgId, work) {
      const session: TenantSession = {
        orgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          calls.push({ text, params });

          if (text === IMPORT_FOR_CONSUMER_SQL) {
            return (options.missing ? [] : [record]) as unknown as T[];
          }
          if (text === MARK_RUNNING_SQL) {
            if (record.status === "queued") record.status = "running";
            return [] as T[];
          }
          if (text === CLAIM_IMPORT_ROW_SQL) {
            const rowNo = Number(params[2]);
            if (rows.has(rowNo)) return [] as T[];
            rows.set(rowNo, { status: "running", order_id: null, reason: null });
            return [{ row_no: rowNo }] as unknown as T[];
          }
          if (text === "savepoint import_row" || text === "release savepoint import_row") {
            return [] as T[];
          }
          if (text === "rollback to savepoint import_row") {
            // The order written for this row is undone; the claim survives.
            orders = Math.max(0, orders);
            return [] as T[];
          }
          if (text === CUSTOMER_EXISTS_SQL) {
            if (params[1] === options.missingCustomer) return [] as T[];
            return [{ customer_id: "C1", name: "Ayesha Traders", city: "Lahore" }] as unknown as T[];
          }
          if (text === NEW_ORDER_ID_SQL) {
            lastOrderId = `ord-${++orders}`;
            return [{ order_id: lastOrderId }] as unknown as T[];
          }
          if (text === INSERT_ORDER_SQL) {
            return [{ order_id: lastOrderId, order_date: "2026-01-31" }] as unknown as T[];
          }
          if (text === INSERT_ORDER_LINE_SQL) {
            return [{ product_id: params[4], quantity: params[3], unit_price: 70 }] as unknown as T[];
          }
          if (text === ORDER_TOTALS_SQL) {
            return [{ lines: 1, units: 2, total: 140 }] as unknown as T[];
          }
          if (text === FINISH_IMPORT_ROW_SQL) {
            const rowNo = Number(params[2]);
            rows.set(rowNo, {
              status: String(params[3]),
              order_id: params[4] === null ? null : String(params[4]),
              reason: params[5] === null ? null : String(params[5]),
            });
            return [{ row_no: rowNo, status: params[3], order_id: params[4] }] as unknown as T[];
          }
          if (text === COUNT_IMPORT_ROWS_SQL) {
            let done = 0;
            let failed = 0;
            for (const row of rows.values()) {
              if (row.status === "done") done++;
              if (row.status === "failed") failed++;
            }
            return [{ done, failed }] as unknown as T[];
          }
          if (text === FINISH_IMPORT_SQL || text === UPDATE_IMPORT_COUNTS_SQL) {
            record.done_rows = Number(params[2]);
            record.failed_rows = Number(params[3]);
            if (text === FINISH_IMPORT_SQL) record.status = "finished";
            return [record] as unknown as T[];
          }
          if (text === REFUSE_IMPORT_SQL) {
            record.status = "refused";
            record.refusal_reason = String(params[2]);
            return [record] as unknown as T[];
          }
          return [] as T[];
        },
      };
      return work(session);
    },
  };

  return { db, calls, record, rows };
}

const authWith = (members: { organizationId: string; role: string }[]): Auth =>
  ({
    $context: Promise.resolve({ adapter: { findMany: async () => members } }),
  }) as unknown as Auth;

const memberOfStockroom = authWith([{ organizationId: identity.orgId, role: "member" }]);

const message = (rows: ImportMessage["rows"]): ImportMessage => ({
  orgId: identity.orgId,
  orgName: identity.orgName,
  userId: identity.userId,
  requestId: "imp-1",
  importId: "imp-1",
  batch: 0,
  rows,
});

describe("processImportMessage", () => {
  it("writes the good rows and records the bad ones with a reason", async () => {
    const { db, calls, record } = importDb({ totalRows: 2, missingCustomer: "C-gone" });

    const outcome = await processImportMessage({ auth: memberOfStockroom, db }, message([
      { row_no: 1, customer_id: "C1", product_id: "heater-1", quantity: 2, order_date: null, error: null },
      { row_no: 2, customer_id: "C-gone", product_id: "heater-1", quantity: 1, order_date: null, error: null },
    ]));

    expect(outcome).toMatchObject({ status: "handled", done: 1, failed: 1, finished: true });
    expect(record.status).toBe("finished");

    // The order is written through the step 7 tenant router: company as $1.
    const insertOrder = calls.find((call) => call.text === INSERT_ORDER_SQL);
    expect(insertOrder?.params[0]).toBe(identity.orgId);
  });

  it("does not write a row twice when the same message is delivered again", async () => {
    const { db, calls } = importDb({ totalRows: 1 });
    const rows = [
      { row_no: 1, customer_id: "C1", product_id: "heater-1", quantity: 2, order_date: null, error: null },
    ];

    await processImportMessage({ auth: memberOfStockroom, db }, message(rows));
    const second = await processImportMessage({ auth: memberOfStockroom, db }, message(rows));

    // The first delivery finished the import, so the retry finds nothing left
    // to do: the point is that it writes no second order.
    expect(second).toEqual({ status: "skipped", reason: "finished" });
    expect(calls.filter((call) => call.text === INSERT_ORDER_SQL)).toHaveLength(1);
  });

  it("records a row the producer already knew was malformed", async () => {
    const { db, calls } = importDb({ totalRows: 1 });

    const outcome = await processImportMessage({ auth: memberOfStockroom, db }, message([
      {
        row_no: 1,
        customer_id: "C1",
        product_id: "heater-1",
        quantity: 0,
        order_date: null,
        error: "quantity must be a whole number from 1 to 1000, got \"0\"",
      },
    ]));

    expect(outcome).toMatchObject({ status: "handled", done: 0, failed: 1 });
    expect(calls.some((call) => call.text === INSERT_ORDER_SQL)).toBe(false);
  });

  it("refuses the import when the user is no longer a member", async () => {
    const { db, calls, record } = importDb();

    const outcome = await processImportMessage(
      { auth: authWith([]), db },
      message([
        { row_no: 1, customer_id: "C1", product_id: "heater-1", quantity: 2, order_date: null, error: null },
      ]),
    );

    expect(outcome).toMatchObject({ status: "refused" });
    expect(record.status).toBe("refused");
    expect(record.refusal_reason).toContain("no longer a member");
    expect(calls.some((call) => call.text === INSERT_ORDER_SQL)).toBe(false);
  });

  it("refuses a role that may not import", async () => {
    const { db } = importDb();

    const outcome = await processImportMessage(
      { auth: authWith([{ organizationId: identity.orgId, role: "viewer" }]), db },
      message([
        { row_no: 1, customer_id: "C1", product_id: "heater-1", quantity: 2, order_date: null, error: null },
      ]),
    );

    expect(outcome).toMatchObject({ status: "refused" });
  });

  it("skips a message whose import is not in this company", async () => {
    const { db, calls } = importDb({ missing: true });

    const outcome = await processImportMessage({ auth: memberOfStockroom, db }, message([
      { row_no: 1, customer_id: "C1", product_id: "heater-1", quantity: 2, order_date: null, error: null },
    ]));

    expect(outcome).toEqual({ status: "skipped", reason: "missing" });
    expect(calls.some((call) => call.text === INSERT_ORDER_SQL)).toBe(false);
  });
});

/** ---------------------------------------------------------------------------
 * The producer tool, through the MCP handler
 * ------------------------------------------------------------------------- */

type ToolBody = {
  result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, unknown> };
  error?: { message: string };
};

/** A database that only answers the import bookkeeping the two tools need. */
function toolDb(options: { status?: Row | null; failures?: Row[] } = {}): Database {
  return {
    async forTenant(_orgId, work) {
      const session: TenantSession = {
        orgId: identity.orgId,
        async query<T extends Row = Row>(text: string) {
          if (text === INSERT_IMPORT_SQL) return [{ import_id: "imp-test" }] as unknown as T[];
          if (text === IMPORT_BY_ID_SQL || text === LATEST_IMPORT_SQL) {
            return (options.status ? [options.status] : []) as unknown as T[];
          }
          if (text === COUNT_IMPORT_FAILURES_SQL) {
            return [{ failed: (options.failures ?? []).length }] as unknown as T[];
          }
          if (text === IMPORT_FAILURES_SQL) return (options.failures ?? []) as unknown as T[];
          return [] as T[];
        },
      };
      return work(session);
    },
  };
}

async function callTool(
  db: Database,
  queue: ReturnType<typeof memoryQueue>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolBody> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth,
      identity,
      db,
      state: memoryUserState(),
      queue,
      env: { CONFIRMATION_SECRET: "test-confirmation-secret" },
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    { BETTER_AUTH_URL: "http://localhost:8787", CONFIRMATION_SECRET: "test-confirmation-secret" } as unknown as Env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  return (await response.json()) as ToolBody;
}

describe("bulk_import_orders", () => {
  it("queues one message per fifty rows, each with the tenant envelope", async () => {
    const queue = memoryQueue();
    const body = await callTool(toolDb(), queue, "bulk_import_orders", { csv: csvLines(120) });

    expect(body.result?.isError).toBeUndefined();
    expect(queue.messages).toHaveLength(3);
    expect(queue.messages[0]?.rows).toHaveLength(ROWS_PER_MESSAGE);
    expect(queue.messages[2]?.rows).toHaveLength(20);

    const first = queue.messages[0]!;
    expect(first.orgId).toBe(identity.orgId);
    expect(first.userId).toBe(identity.userId);
    expect(first.importId).toBe(first.requestId);
    expect(first.batch).toBe(0);

    expect(body.result?.structuredContent).toMatchObject({
      total_rows: 120,
      batch_count: 3,
      rows_per_message: ROWS_PER_MESSAGE,
      status: "queued",
    });
    expect(body.result?.content?.[0]?.text).toContain("get_import_status");
  });

  it("refuses a CSV whose header is wrong before queueing anything", async () => {
    const queue = memoryQueue();
    const body = await callTool(toolDb(), queue, "bulk_import_orders", {
      csv: "ref,customer,product,qty\n1,C1,heater-1,2",
    });

    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("missing");
    expect(queue.messages).toHaveLength(0);
  });
});

describe("get_import_status", () => {
  const finished: Row = {
    import_id: "imp-1",
    status: "finished",
    total_rows: 3,
    batch_count: 1,
    done_rows: 2,
    failed_rows: 1,
    refusal_reason: null,
    created_at: "2026-12-02T10:00:00+00",
    updated_at: "2026-12-02T10:00:05+00",
    finished_at: "2026-12-02T10:00:05+00",
  };

  it("reports rows done, rows failed and why", async () => {
    const body = await callTool(
      toolDb({
        status: finished,
        failures: [{ row_no: 3, reason: 'No customer with id "C-gone" in Stockroom.' }],
      }),
      memoryQueue(),
      "get_import_status",
      { import_id: "imp-1" },
    );

    const text = body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("Done: 2. Failed: 1.");
    expect(text).toContain("row 3: No customer");
    expect(body.result?.structuredContent).toMatchObject({ finished: true, remaining: 0, failed_total: 1 });
  });

  it("says when the user has no imports yet", async () => {
    const body = await callTool(toolDb({ status: null }), memoryQueue(), "get_import_status");

    expect(body.result?.content?.[0]?.text).toContain("have not started a bulk import");
  });
});
