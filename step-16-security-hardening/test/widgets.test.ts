import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "../src/widgets";
import { callTool, postMcp, readBody } from "./helpers/mcp";
import { removeCompany, seedCompany } from "./helpers/seed";
import { signIn, type SignedIn } from "./helpers/sign-in";

// Step 9: the widgets are ui:// resources. These checks need no Neon.
let token = "";
beforeAll(async () => {
  ({ token } = await signIn());
});

type ResourceList = { resources: { uri: string; mimeType?: string }[] };
type ResourceRead = { contents: { uri: string; mimeType?: string; text?: string }[] };

type ToolList = { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] };

// Which tool shows which widget.
const LINKS: Record<string, string> = {
  list_orders: WIDGETS.ordersTable.uri,
  get_sales_summary: WIDGETS.salesChart.uri,
  open_order_form: WIDGETS.orderForm.uri,
  // Step 14: progress, then the report, for both ways to start one.
  generate_sales_report: WIDGETS.taskStatus.uri,
  start_sales_report: WIDGETS.taskStatus.uri,
};

describe("tool to widget links", () => {
  it("each widget tool points at its ui:// resource, and the link resolves", async () => {
    const body = await readBody(await postMcp(token, "tools/list"));
    const { tools } = body.result as unknown as ToolList;
    const uris = new Set<string>(Object.values(WIDGETS).map((w) => w.uri));
    for (const [name, uri] of Object.entries(LINKS)) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?._meta?.ui?.resourceUri).toBe(uri);
      expect(uris.has(uri)).toBe(true);
    }
  });
});

// Tenant isolation for the widgets' tools, against the Neon dev branch
// (skipped without .env). A widget's callServerTool reaches /mcp with the
// user's own token, exactly like these calls, so it gets the same checks.
const ownerUrl = env.TEST_OWNER_DATABASE_URL;
describe.skipIf(!ownerUrl)("order form tools", () => {
  let seeded: SignedIn;
  let empty: SignedIn;
  beforeAll(async () => {
    [seeded, empty] = await Promise.all([signIn("Form Co admin"), signIn("Other Co admin")]);
    await seedCompany(ownerUrl, seeded.orgId);
  });
  afterAll(async () => {
    if (seeded) await removeCompany(ownerUrl, seeded.orgId);
  });

  type Choices = { customers: { email: string }[]; products: { name: string }[]; prefill: { customer: string | null; items: unknown[] } };

  it("open_order_form lists only the caller's own customers and products, and pre-fills what exists", async () => {
    const mine = (await callTool(seeded.token, "open_order_form")).result?.structuredContent as unknown as Choices;
    expect(mine.customers.length).toBeGreaterThan(0);
    expect(mine.products.length).toBeGreaterThan(0);

    const customer = mine.customers[0]!.email;
    const product = mine.products[0]!.name;
    const prefilled = (await callTool(seeded.token, "open_order_form", { customer, items: [{ product, quantity: 2 }, { product: "No Such Thing", quantity: 1 }] }))
      .result?.structuredContent as unknown as Choices;
    expect(prefilled.prefill).toEqual({ customer, items: [{ product, quantity: 2 }] });

    // Another company sees none of them, even when it names them.
    const theirs = (await callTool(empty.token, "open_order_form", { customer, items: [{ product, quantity: 2 }] })).result?.structuredContent as unknown as Choices;
    expect(theirs.customers).toEqual([]);
    expect(theirs.products).toEqual([]);
    expect(theirs.prefill).toEqual({ customer: null, items: [] });
  });

  it("the form's create_order call can't order for another company's customer", async () => {
    const mine = (await callTool(seeded.token, "open_order_form")).result?.structuredContent as unknown as Choices;
    const res = await callTool(empty.token, "create_order", {
      customer: mine.customers[0]!.email,
      items: [{ product: mine.products[0]!.name, quantity: 1 }],
    });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain("Nothing was saved");
  });
});

describe("widget resources", () => {
  it("lists every widget as an MCP App resource", async () => {
    const body = await readBody(await postMcp(token, "resources/list"));
    const { resources } = body.result as unknown as ResourceList;
    for (const widget of Object.values(WIDGETS)) {
      expect(resources).toContainEqual(expect.objectContaining({ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE }));
    }
  });

  it("serves each widget as one self-contained HTML page", async () => {
    for (const widget of Object.values(WIDGETS)) {
      const body = await readBody(await postMcp(token, "resources/read", { uri: widget.uri }, widget.uri));
      const [content] = (body.result as unknown as ResourceRead).contents;
      expect(content?.mimeType).toBe(RESOURCE_MIME_TYPE);
      const html = content?.text ?? "";
      expect(html).toContain("<!doctype html>");
      // Everything is inlined: the sandbox's default CSP would block any
      // script or stylesheet loaded from another origin.
      expect(html).not.toMatch(/<script[^>]+src=/i);
      expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/i);
    }
  });
});
