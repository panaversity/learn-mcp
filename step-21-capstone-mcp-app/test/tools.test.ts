import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Query } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import { memoryUserState } from "./memory-state";

/**
 * The decisions a tool makes before it touches the database: the role check, the
 * confirmation on a destructive write, and which tools exist at all.
 *
 * Auth and the database are stubbed, because these tests are about the server's
 * own answers, not about OAuth or Neon. A tool that reaches the stub database
 * fails loudly, so a test that expects a refusal cannot pass by accident.
 */
const stubAuth = {
  $context: Promise.resolve({
    adapter: {
      findMany: async () => [{ organizationId: "org_stockroom", role: "member" }],
      findOne: async () => ({ name: "Ali", email: "ali@example.com" }),
    },
  }),
} as unknown as Auth;

const stubDb: Database = {
  forTenant: async () => {
    throw new Error("this test must not reach the database");
  },
};

/** Two suppliers, so a test can check that their ids reach the model. */
const supplierRows = [
  {
    supplier_id: "3f1c2b9e-0c4a-4f8e-9b7d-1a2b3c4d5e6f",
    name: "Northwind Paper Co.",
    email: "orders@northwind-paper.example",
    lead_time_days: 4,
    terms: "Net 30",
  },
  {
    supplier_id: "7a8b9c0d-1e2f-4a3b-8c5d-6e7f80912a3b",
    name: "Harbor Fasteners",
    email: "sales@harbor-fasteners.example",
    lead_time_days: 2,
    terms: "Net 15",
  },
];

const suppliersDb: Database = {
  forTenant: async (orgId, work) =>
    work({ orgId, query: (async () => supplierRows) as unknown as Query }),
};

const env = {
  BETTER_AUTH_URL: "http://localhost:8787",
  CONFIRMATION_SECRET: "test-confirmation-secret",
} as unknown as Env;

const identity = (role: string): Identity => ({
  userId: "user_ali",
  userName: "Ali",
  orgId: "org_stockroom",
  orgName: "Northwind Hardware",
  role,
});

async function call(method: string, params: unknown, role = "member", name = "", db: Database = stubDb) {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity: identity(role),
      db,
      state: memoryUserState(),
      confirmation: { CONFIRMATION_SECRET: "test-confirmation-secret" },
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        // The MCP handler validates the Host; a Request built by hand has none.
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...(params as object),
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  return (await response.json()) as {
    result?: {
      isError?: boolean;
      content?: { text?: string }[];
      structuredContent?: Record<string, unknown>;
      tools?: { name: string }[];
    };
    error?: { message: string };
  };
}

const callTool = (name: string, args: Record<string, unknown>, role = "member") =>
  call("tools/call", { name, arguments: args }, role, name);

describe("tools", () => {
  it("publishes the inventory tools", async () => {
    const body = await call("tools/list", {});
    const names = (body.result?.tools ?? []).map((tool) => tool.name);

    for (const expected of [
      "list_products",
      "get_stock",
      "list_suppliers",
      "reorder_suggestions",
      "open_reorder_form",
      "create_purchase_order",
      "list_purchase_orders",
      "get_purchase_order",
      "approve_purchase_order",
      "receive_purchase_order",
      "adjust_stock",
      "save_po_draft",
      "view_po_draft",
      "submit_po_draft",
      "open_inventory_dashboard",
      "read_company_playbook",
      "update_company_playbook",
      "load_demo_inventory",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("offers starter prompts", async () => {
    const body = (await call("prompts/list", {})) as {
      result?: { prompts?: { name: string }[] };
    };
    const names = (body.result?.prompts ?? []).map((prompt) => prompt.name);
    expect(names).toContain("weekly-stock-check");
    expect(names).toContain("month-end-stock-valuation");
  });

  it("lists the catalogue and supplier resources", async () => {
    const body = (await call("resources/list", {})) as {
      result?: { resources?: { uri: string }[] };
    };
    const uris = (body.result?.resources ?? []).map((resource) => resource.uri);
    expect(uris).toContain("stockroom://catalog");
    expect(uris).toContain("stockroom://suppliers");
  });

  it("refuses approval from a member", async () => {
    const body = await callTool("approve_purchase_order", { reference: "PO-1A2B3C4D" }, "member");
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("Only an owner, admin or manager");
  });

  it("lets a manager past the role check", async () => {
    // A manager is allowed through, so the failure is the stubbed database, not
    // the role. That is what proves the check is on the role, not on the name.
    const body = await callTool("approve_purchase_order", { reference: "PO-1A2B3C4D" }, "manager");
    expect(body.result?.content?.[0]?.text).not.toContain("Only an owner, admin or manager");
    expect(body.result?.content?.[0]?.text).toContain("database");
  });

  it("refuses a playbook change from a member", async () => {
    const body = await callTool("update_company_playbook", { reorder_rules: "Order on Mondays" }, "member");
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("Only an owner, admin or manager");
  });

  it("asks for confirmation before adjusting stock", async () => {
    const body = await callTool("adjust_stock", {
      sku: "PAP-A4-500",
      quantity: -2,
      kind: "damaged",
      note: "Two reams water damaged",
    });

    expect(body.result?.content?.[0]?.text).toContain("Confirmation required");
    expect(body.result?.structuredContent?.confirmation_required).toBe(true);
    expect(body.result?.structuredContent?.confirm_text).toBe("adjust stock");
  });

  it("shows each supplier's id in the text, so an order can use it", async () => {
    // Before this, list_suppliers gave the name and terms but not the id that
    // create_purchase_order requires, so the model had to guess one.
    const body = await call(
      "tools/call",
      { name: "list_suppliers", arguments: {} },
      "member",
      "list_suppliers",
      suppliersDb,
    );
    const text = body.result?.content?.[0]?.text ?? "";

    expect(text).toContain("Supplier ID");
    for (const supplier of supplierRows) {
      expect(text).toContain(supplier.supplier_id);
    }
  });

  it("refuses a confirmation token it did not sign", async () => {
    const body = await callTool("adjust_stock", {
      sku: "PAP-A4-500",
      quantity: -2,
      kind: "damaged",
      note: "Two reams water damaged",
      confirmation_token: "not-a-real-token.signature",
      confirmation_text: "adjust stock",
    });

    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("refused");
  });
});
