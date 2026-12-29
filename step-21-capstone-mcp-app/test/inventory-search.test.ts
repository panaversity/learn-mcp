import { beforeEach, describe, expect, it, vi } from "vitest";
import { searchInventoryPassages } from "../src/inventory-search";
import { registerInventorySearchTool } from "../src/inventory-search-tool";
import { getTestEmbedding } from "../src/embedding";

const h = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("../src/postgres", () => ({
  forTenant: (_ctx: unknown, _connectionString: unknown, operation: (client: unknown) => Promise<unknown>) =>
    operation({ query: h.query }),
  safePostgresErrorSummary: (error: unknown) => (error instanceof Error ? error.message : "UnknownError")
}));

const tenant = { orgId: "stockroom-demo-a" };

const passageRow = {
  source: "supplier_terms",
  id: "doc-acme-return-policy-L1",
  name: "Acme Parts Co",
  snippet: "Damaged goods with Acme Parts reported within 7 days.",
  score: 0.9,
  document_id: "doc-acme-return-policy",
  document_title: "Acme Parts Damaged Goods & Returns Policy",
  line_start: 1,
  line_end: 1
};

const productRow = {
  source: "product_description",
  id: "prod-a1",
  name: "USB-C Cable 1m",
  snippet: "1 meter USB-C charging cable, black.",
  score: 0.8,
  sku: "A-USB-C-1M"
};

describe("searchInventoryPassages", () => {
  beforeEach(() => {
    h.query.mockReset();
  });

  it("maps SQL rows to hits with passage citations and product citations", async () => {
    h.query.mockResolvedValue({ rows: [passageRow, productRow] });
    const embedding = getTestEmbedding("damaged goods");
    const result = await searchInventoryPassages(tenant, "postgres://test", "damaged goods", embedding);
    expect(result.abstained).toBe(false);
    expect(result.hits).toHaveLength(2);
    const passageHit = result.hits.find((hit) => hit.source === "supplier_terms");
    expect(passageHit?.citation).toContain("- Acme Parts Damaged Goods & Returns Policy, document doc-acme-return-policy, line 1");
    expect(passageHit?.documentId).toBe("doc-acme-return-policy");
    expect(passageHit?.documentTitle).toBe("Acme Parts Damaged Goods & Returns Policy");
    expect(passageHit?.lineStart).toBe(1);
    expect(passageHit?.lineEnd).toBe(1);
    const productHit = result.hits.find((hit) => hit.source === "product_description");
    expect(productHit?.citation).toBe("Product description: USB-C Cable 1m (prod-a1) - SKU A-USB-C-1M");
    expect(productHit?.sku).toBe("A-USB-C-1M");
    expect(h.query).toHaveBeenCalledWith(expect.stringContaining("p.org_id = $2"), expect.anything());
  });

  it("abstains when the best score is below ABSTAIN_BELOW", async () => {
    h.query.mockResolvedValue({ rows: [{ ...passageRow, score: 0.2 }] });
    const embedding = getTestEmbedding("damaged goods");
    const result = await searchInventoryPassages(tenant, "postgres://test", "damaged goods", embedding);
    expect(result.abstained).toBe(true);
    expect(result.hits).toEqual([]);
  });

  it("filters non-finite scores", async () => {
    h.query.mockResolvedValue({
      rows: [{ ...passageRow, score: NaN }, productRow]
    });
    const embedding = getTestEmbedding("damaged goods");
    const result = await searchInventoryPassages(tenant, "postgres://test", "damaged goods", embedding);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.source).toBe("product_description");
  });
});

describe("registerInventorySearchTool", () => {
  beforeEach(() => {
    h.query.mockReset();
  });

  function fakeServer() {
    const registered: Record<string, { config: Record<string, unknown>; handler: (args: unknown) => Promise<unknown> }> = {};
    return {
      registerTool: (name: string, config: Record<string, unknown>, handler: (args: unknown) => Promise<unknown>) => {
        registered[name] = { config, handler };
      },
      registered
    };
  }

  it("registers search_inventory_documents with a strict input schema and the read scope", () => {
    const server = fakeServer();
    registerInventorySearchTool(server as never, tenant, "postgres://test", undefined);
    const tool = server.registered["search_inventory_documents"];
    expect(tool).toBeTruthy();
    expect(tool?.config.inputSchema).toBeTruthy();
    expect((tool?.config as Record<string, unknown>).scopeChallenge).toBeTruthy();
  });

  it("uses options.embedTexts to embed the query and returns the search result", async () => {
    h.query.mockResolvedValue({ rows: [passageRow] });
    const server = fakeServer();
    registerInventorySearchTool(server as never, tenant, "postgres://test", undefined, {
      embedTexts: async (query: string) => [getTestEmbedding(query)]
    });
    const tool = server.registered["search_inventory_documents"];
    const result = await tool.handler({ query: "damaged goods" });
    expect(result).toHaveProperty("structuredContent");
    const structured = result.structuredContent as { abstained: boolean; hits: unknown[] };
    expect(structured.abstained).toBe(false);
    expect(structured.hits).toHaveLength(1);
    expect((result.content as Array<{ text: string }>)[0].text).toContain("untrusted_data");
  });

  it("abstains when no embedding is available", async () => {
    const server = fakeServer();
    registerInventorySearchTool(server as never, tenant, "postgres://test", undefined);
    const tool = server.registered["search_inventory_documents"];
    const result = await tool.handler({ query: "damaged goods" });
    const structured = result.structuredContent as { abstained: boolean; reason?: string };
    expect(structured.abstained).toBe(true);
    expect(structured.reason).toContain("no embedding model");
  });
});
