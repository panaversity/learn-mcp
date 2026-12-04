import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import {
  CUSTOMER_EXISTS_SQL,
  INSERT_ORDER_LINE_SQL,
  INSERT_ORDER_SQL,
  NEW_ORDER_ID_SQL,
  ORDER_TOTALS_SQL,
} from "../src/orders";
import type { UserStateStore } from "../src/user-state";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";

/**
 * Step 11 through the MCP layer: the draft order that survives between messages.
 *
 * The database and auth instance are stubs, but the tools, the draft store and
 * the rate limit are real code. What these tests protect:
 *
 * - the draft lives in the user's state store, not in the server object, so a
 *   fresh server (a fresh request) still finds it;
 * - nothing reaches the sales database until `submit_draft`;
 * - the draft is cleared only after the order was written, and kept when the
 *   write fails, so a rep never loses work they built over several messages;
 * - the per-user write limit refuses the 21st write in a minute with a wait the
 *   model can act on.
 */

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "member",
};

const stubAuth = { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth;

type Call = { text: string; params: unknown[] };

/** A database that answers the five order statements and records them. */
function orderDb(options: { missingProduct?: string } = {}): { db: Database; calls: Call[] } {
  const calls: Call[] = [];

  const db: Database = {
    async forTenant(orgId, work) {
      const session: TenantSession = {
        orgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          calls.push({ text, params });

          if (text === CUSTOMER_EXISTS_SQL) {
            return [{ customer_id: "C1", name: "Ayesha Traders", city: "Lahore" }] as unknown as T[];
          }
          if (text === NEW_ORDER_ID_SQL) {
            return [{ order_id: "ord-test123" }] as unknown as T[];
          }
          if (text === INSERT_ORDER_SQL) {
            return [{ order_id: "ord-test123", order_date: "2026-12-02" }] as unknown as T[];
          }
          if (text === INSERT_ORDER_LINE_SQL) {
            const productId = String(params[4]);
            if (productId === options.missingProduct) return [] as T[];
            return [{ product_id: productId, quantity: params[3], unit_price: 89.5 }] as unknown as T[];
          }
          if (text === ORDER_TOTALS_SQL) {
            return [{ lines: 1, units: 2, total: 179 }] as unknown as T[];
          }
          return [] as T[];
        },
      };
      return work(session);
    },
  };

  return { db, calls };
}

/** One MCP request through the real handler, the way a client sends it. */
async function mcp(
  state: UserStateStore,
  db: Database,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, unknown> }> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity,
      db,
      state,
      queue: memoryQueue(),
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
  const body = (await response.json()) as {
    result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, unknown> };
    error?: { message: string };
  };
  expect(body.error).toBeUndefined();
  return body.result ?? {};
}

describe("draft order", () => {
  it("keeps the draft in the user's state, not in the server", async () => {
    const state = memoryUserState();
    const { db } = orderDb();

    // Each call builds a new server, as a new request does.
    await mcp(state, db, "add_to_draft", {
      customer_id: "C1",
      items: [{ product_id: "P1", quantity: 2 }],
    });
    await mcp(state, db, "add_to_draft", { items: [{ product_id: "P2", quantity: 5 }] });

    const viewed = await mcp(state, db, "view_draft");
    const draft = viewed.structuredContent?.draft as {
      customer_id: string;
      items: { product_id: string; quantity: number }[];
    };

    expect(draft.customer_id).toBe("C1");
    expect(draft.items).toEqual([
      { product_id: "P1", quantity: 2 },
      { product_id: "P2", quantity: 5 },
    ]);
    expect(viewed.structuredContent?.ready_to_submit).toBe(true);
  });

  it("writes nothing to the sales database while drafting", async () => {
    const state = memoryUserState();
    const { db, calls } = orderDb();

    await mcp(state, db, "add_to_draft", {
      customer_id: "C1",
      items: [{ product_id: "P1", quantity: 2 }],
    });

    expect(calls).toHaveLength(0);
  });

  it("replaces a repeated product instead of doubling it", async () => {
    const state = memoryUserState();
    const { db } = orderDb();

    await mcp(state, db, "add_to_draft", { items: [{ product_id: "P1", quantity: 2 }] });
    const added = await mcp(state, db, "add_to_draft", { items: [{ product_id: "P1", quantity: 7 }] });

    const draft = added.structuredContent?.draft as { items: { quantity: number }[] };
    expect(draft.items).toEqual([{ product_id: "P1", quantity: 7 }]);
  });

  it("refuses to submit a draft with no customer and keeps the draft", async () => {
    const state = memoryUserState();
    const { db, calls } = orderDb();

    await mcp(state, db, "add_to_draft", { items: [{ product_id: "P1", quantity: 1 }] });
    const submitted = await mcp(state, db, "submit_draft");

    expect(submitted.isError).toBe(true);
    expect(submitted.content?.[0]?.text).toContain("no customer");
    expect(calls).toHaveLength(0);
    expect((await state.readDraft())?.items).toHaveLength(1);
  });

  it("saves the order through the shared, catalogue-priced write and clears the draft", async () => {
    const state = memoryUserState();
    const { db, calls } = orderDb();

    await mcp(state, db, "add_to_draft", {
      customer_id: "C1",
      items: [{ product_id: "P1", quantity: 2 }],
    });
    const submitted = await mcp(state, db, "submit_draft");

    expect(submitted.isError).toBeUndefined();
    expect(submitted.content?.[0]?.text).toContain("Saved order ord-test123");
    expect(submitted.structuredContent?.draft_cleared).toBe(true);
    expect(await state.readDraft()).toBeNull();

    // The order is written by the same statements create_order uses: the company
    // as $1, and the price from the catalogue rather than from the draft.
    const insertLine = calls.find((call) => call.text === INSERT_ORDER_LINE_SQL);
    expect(insertLine?.params[0]).toBe(identity.orgId);
    expect(insertLine?.text).toContain("p.list_price");
    expect(insertLine?.params).toHaveLength(5);
  });

  it("keeps the draft when a product no longer exists", async () => {
    const state = memoryUserState();
    const { db } = orderDb({ missingProduct: "P-gone" });

    await mcp(state, db, "add_to_draft", {
      customer_id: "C1",
      items: [{ product_id: "P-gone", quantity: 3 }],
    });
    const submitted = await mcp(state, db, "submit_draft");

    expect(submitted.isError).toBe(true);
    expect(submitted.content?.[0]?.text).toContain("No product with id");
    expect(submitted.content?.[0]?.text).toContain("draft was kept");
    expect((await state.readDraft())?.items[0]?.product_id).toBe("P-gone");
  });

  it("clears a draft on request", async () => {
    const state = memoryUserState();
    const { db } = orderDb();

    await mcp(state, db, "add_to_draft", { items: [{ product_id: "P1", quantity: 1 }] });
    const first = await mcp(state, db, "clear_draft");
    const token = first.structuredContent?.requestState as string;
    const cleared = await mcp(state, db, "clear_draft", {
      confirmation_token: token,
      confirmation_text: "DISCARD DRAFT",
    });

    expect(cleared.content?.[0]?.text).toContain("Draft discarded");
    expect(await state.readDraft()).toBeNull();
  });
});

describe("per-user write rate limit", () => {
  it("allows 20 write calls a minute and refuses the 21st with a wait", async () => {
    const state = memoryUserState();
    const { db, calls } = orderDb();

    for (let index = 0; index < 20; index++) {
      const added = await mcp(state, db, "add_to_draft", {
        items: [{ product_id: "P1", quantity: 1 }],
      });
      expect(added.isError).toBeUndefined();
    }

    const refused = await mcp(state, db, "add_to_draft", {
      items: [{ product_id: "P1", quantity: 1 }],
    });

    expect(refused.isError).toBe(true);
    expect(refused.content?.[0]?.text).toContain("Rate limit reached");
    expect(refused.content?.[0]?.text).toContain("Try again in");
    expect(refused.content?.[0]?.text).toContain("Nothing was saved");
    expect(calls).toHaveLength(0);

    // The refusal changed nothing: the draft is what the 20 allowed calls left.
    expect((await state.readDraft())?.items).toHaveLength(1);
  });

  it("counts every write tool, not just the draft ones", async () => {
    const state = memoryUserState({ limit: 1 });
    const { db } = orderDb();

    const seeded = await mcp(state, db, "create_order", {
      customer_id: "C1",
      items: [{ product_id: "P1", quantity: 1 }],
    });
    expect(seeded.isError).toBeUndefined();

    const refused = await mcp(state, db, "add_to_draft", {
      items: [{ product_id: "P1", quantity: 1 }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content?.[0]?.text).toContain("Rate limit reached");
  });

  it("does not count read tools", async () => {
    const state = memoryUserState({ limit: 1 });
    const { db } = orderDb();

    await mcp(state, db, "view_draft");
    await mcp(state, db, "view_draft");

    const write = await mcp(state, db, "clear_draft");
    expect(write.isError).toBeUndefined();
  });
});
