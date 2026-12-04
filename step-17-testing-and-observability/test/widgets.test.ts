import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import { WIDGET_MIME_TYPE, WIDGET_URIS } from "../src/widgets";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";

/**
 * Step 09 without a browser: the checks that keep a widget a standard MCP App.
 *
 * The pages are built by `npm run build:widgets`, so these tests read the real
 * bundles the Worker serves. What they protect: the mime type that makes a host
 * render a page instead of printing it, the tool-to-resource links, a page that
 * needs no network (the iframe's CSP blocks it), and the rule that the form's
 * write still goes through the company-scoped tool.
 */

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

const stubAuth = { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth;

/** A database that answers the two form queries and records every parameter. */
function recordingDb(): { db: Database; calls: { text: string; params: unknown[] }[] } {
  const calls: { text: string; params: unknown[] }[] = [];

  const db: Database = {
    async forTenant(orgId, work) {
      const session: TenantSession = {
        orgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          calls.push({ text, params });
          if (text.includes("from public.customers")) {
            return [
              { customer_id: "C1", name: "Ayesha Traders", city: "Lahore", orders: 4 },
            ] as unknown as T[];
          }
          if (text.includes("from public.products")) {
            return [
              { product_id: "P1", product: "Heater", category: "Home", list_price: 89.5 },
            ] as unknown as T[];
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
  db: Database,
  method: string,
  params: Record<string, unknown> = {},
  /** The 2026-07-28 spec repeats the target (tool or uri) in an `Mcp-Name` header. */
  name?: string,
): Promise<Record<string, unknown>> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity,
      db,
      state: memoryUserState(),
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
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    {} as Env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

type ResourceListing = { uri: string; mimeType?: string; name: string };

describe("widget resources", () => {
  it("serves each screen with the MCP Apps mime type", async () => {
    const { db } = recordingDb();
    const body = await mcp(db, "resources/list");
    const resources = ((body.result as { resources?: ResourceListing[] })?.resources ?? []);

    const uris = resources.map((resource) => resource.uri);
    expect(uris).toEqual(
      expect.arrayContaining([WIDGET_URIS.orders, WIDGET_URIS.chart, WIDGET_URIS.orderForm]),
    );

    for (const uri of [WIDGET_URIS.orders, WIDGET_URIS.chart, WIDGET_URIS.orderForm]) {
      const listed = resources.find((resource) => resource.uri === uri);
      // "text/html" alone is not enough: the host renders only this one.
      expect(listed?.mimeType).toBe(WIDGET_MIME_TYPE);
    }
  });

  it("returns one self-contained page per resource", async () => {
    const { db } = recordingDb();

    for (const uri of [WIDGET_URIS.orders, WIDGET_URIS.chart, WIDGET_URIS.orderForm]) {
      const body = await mcp(db, "resources/read", { uri }, uri);
      const contents = (
        body.result as { contents?: { uri: string; mimeType: string; text: string }[] }
      )?.contents;
      const page = contents?.[0];

      expect(page?.uri).toBe(uri);
      expect(page?.mimeType).toBe(WIDGET_MIME_TYPE);

      const html = page?.text ?? "";
      expect(html).toContain('<div id="root"></div>');
      // The iframe blocks other origins, so the page must carry its own code:
      // no <script src>, and no import from a CDN.
      expect(html).not.toMatch(/<script[^>]+src=/i);
      expect(html).not.toContain("esm.sh");
      expect(html).not.toMatch(/<link[^>]+href="http/i);
    }
  });

  it("links every screen to a real resource", async () => {
    const { db } = recordingDb();
    const body = await mcp(db, "tools/list");
    const tools = ((body.result as { tools?: { name: string; _meta?: Record<string, unknown> }[] })
      ?.tools ?? []);

    const linked = (name: string) => {
      const tool = tools.find((candidate) => candidate.name === name);
      const ui = tool?._meta?.ui as { resourceUri?: string } | undefined;
      return ui?.resourceUri;
    };

    expect(linked("list_orders")).toBe(WIDGET_URIS.orders);
    expect(linked("get_sales_summary")).toBe(WIDGET_URIS.chart);
    expect(linked("open_order_form")).toBe(WIDGET_URIS.orderForm);
  });

  it("keeps the widgets standard: no client-specific API in the page", async () => {
    const { db } = recordingDb();
    const body = await mcp(db, "resources/read", { uri: WIDGET_URIS.orderForm }, WIDGET_URIS.orderForm);
    const html =
      (body.result as { contents?: { text: string }[] })?.contents?.[0]?.text ?? "";

    // ChatGPT-only calls would tie the widget to one host.
    expect(html).not.toContain("window.openai");
    expect(html).not.toContain("openai:");
    // The standard path back to the server, from the ext-apps SDK.
    expect(html).toContain("create_order");
  });
});

describe("open_order_form", () => {
  it("scopes both queries to the caller's company", async () => {
    const { db, calls } = recordingDb();
    const body = await mcp(db, "tools/call", { name: "open_order_form", arguments: {} }, "open_order_form");

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.params[0]).toBe(identity.orgId);
      expect(call.text).toContain("org_id = $1");
      // The tool takes no company and no ids from the caller.
      expect(call.text).not.toContain("${");
    }

    const structured = (body.result as { structuredContent?: Record<string, unknown> })
      ?.structuredContent;
    expect(structured?.company).toBe(identity.orgName);
    expect((structured?.customers as unknown[])?.length).toBe(1);
    expect((structured?.products as unknown[])?.length).toBe(1);
  });

  it("saves nothing itself: the form's Save calls create_order", async () => {
    const { db, calls } = recordingDb();
    await mcp(db, "tools/call", { name: "open_order_form", arguments: {} }, "open_order_form");

    // Opening the form reads; it never writes.
    for (const call of calls) {
      expect(call.text.trimStart()).toMatch(/^select/i);
    }
  });
});
