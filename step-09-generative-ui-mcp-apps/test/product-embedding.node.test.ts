import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { embed, toVectorLiteral, EMBEDDING_DIMS, type AiLike } from "../src/sales/embed.js";
import { assertValidEmbedding, registerVectorTools, SetProductDescriptionInput } from "../src/sales/pgvector.js";

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>;
interface Registered { name: string; config: { inputSchema: unknown; outputSchema: unknown }; handler: Handler }
interface Query { sql: string; params: unknown[] }
interface DbResult { rowCount?: number | null; rows: unknown[] }

const validVector = (fill = 0): number[] => { const v = new Array<number>(EMBEDDING_DIMS).fill(0); v[0] = fill || 1; return v; };
const caller = { orgId: "org-a", userId: "user-a", role: "admin", tier: "shared" } as const;

function harness(options: { orgId?: string; admin?: boolean; ai?: AiLike; db?: (sql: string, params: unknown[]) => DbResult | Promise<DbResult> } = {}) {
  const tools: Registered[] = []; const queries: Query[] = []; const tenantOrgs: string[] = []; const orgId = options.orgId ?? caller.orgId;
  const server = { registerTool(name: string, config: Registered["config"], handler: Handler) { tools.push({ name, config, handler }); } } as unknown as McpServer;
  const db = { query: async (sql: string, params: unknown[] = []) => { queries.push({ sql, params }); return options.db ? options.db(sql, params) : { rowCount: 0, rows: [] }; } };
  const router = { forTenant: async (c: typeof caller, fn: (dbArg: typeof db) => Promise<unknown>) => { tenantOrgs.push(c.orgId); return fn(db); } };
  registerVectorTools(server, router as never, { ...caller, orgId } as never, options.ai, async () => options.admin ?? true);
  return { tools, queries, tenantOrgs, tool(name: string) { const t = tools.find((x) => x.name === name); if (!t) throw new Error(`no tool ${name}`); return t; } };
}

function setDb(sql: string): DbResult {
  if (sql.includes("SELECT product_id FROM products WHERE product_id=$1 AND org_id=$2")) return { rowCount: 1, rows: [{ product_id: "prod-a" }] };
  if (sql.includes("UPDATE products SET description=")) return { rowCount: 1, rows: [{ product_id: "prod-a" }] };
  return { rowCount: 0, rows: [] };
}

describe("product description + embedding write path", () => {
  it("valid description generates exactly 1,024 finite numbers and correct vector serialization", async () => {
    const vec = await embed(undefined, "TEST step09 product", { test: true }); assertValidEmbedding(vec);
    expect(vec).toHaveLength(EMBEDDING_DIMS); expect(EMBEDDING_DIMS).toBe(1024); expect(vec.every((n) => typeof n === "number" && Number.isFinite(n))).toBe(true);
    const serialized = toVectorLiteral(vec); expect(serialized.startsWith("[")).toBe(true); expect(serialized.endsWith("]")).toBe(true); expect(serialized.slice(1, -1).split(",")).toHaveLength(1024);
  });

  it("rejects empty, whitespace, invalid product ids and oversized descriptions", () => {
    for (const description of ["", "   ", "x".repeat(2001), null, undefined]) expect(SetProductDescriptionInput.safeParse({ product_id: "prod-a", description }).success).toBe(false);
    expect(SetProductDescriptionInput.safeParse({ product_id: "prod-a", description: "x" }).success).toBe(true);
    expect(SetProductDescriptionInput.safeParse({ product_id: "   ", description: "x" }).success).toBe(false); expect(SetProductDescriptionInput.safeParse({ product_id: "x", description: "x", org_id: "org-b" }).success).toBe(false);
  });

  it("rejects invalid embedding dimensions and non-finite values", async () => {
    for (const vec of [null, [], new Array(1023).fill(0), new Array(1025).fill(0), [...new Array(1023).fill(0), Number.NaN], [...new Array(1023).fill(0), Number.POSITIVE_INFINITY], [...new Array(1023).fill(0), "1"], [...new Array(1023).fill(0), null]]) expect(() => assertValidEmbedding(vec)).toThrow();
    expect(() => assertValidEmbedding(validVector())).not.toThrow();
    const wrongSize: AiLike = { async run() { return { data: [new Array(10).fill(0)] }; } }; await expect(embed(wrongSize, "x")).rejects.toThrow(/1,024|1024|finite/);
    const nonFinite: AiLike = { async run() { return { data: [[...new Array(1023).fill(0), Number.NaN]] }; } }; await expect(embed(nonFinite, "x")).rejects.toThrow();
  });

  it("registered tool embeds query-independent description + stores vector; updates only description + embedding in caller org", async () => {
    const h = harness({ db: (sql) => setDb(sql) }); const t = h.tool("set_product_description");
    const result = await t.handler({ product_id: "prod-a", description: "  TEST step09 product  " }); expect(result.isError).not.toBe(true); expect(result.structuredContent).toEqual({ product_id: "prod-a", description_updated: true, embedding_updated: true });
    const select = h.queries.find((q) => q.sql.includes("SELECT product_id FROM products"))!; expect(select.params).toEqual(["prod-a", "org-a"]); expect(select.sql).toContain("org_id=$2"); expect(select.sql).toContain("FOR UPDATE");
    const update = h.queries.find((q) => q.sql.includes("UPDATE products SET description="))!; expect(update.params[0]).toBe("TEST step09 product"); expect(update.params[2]).toBe("prod-a"); expect(update.params[3]).toBe("org-a");
    expect(update.sql).toContain("description_embedding=$2::vector"); expect(update.sql).not.toContain("unit_price="); expect(update.sql).not.toContain("category_id="); expect(update.sql).not.toContain("org_id=$4,");
    const vectorLiteral = update.params[1]; expect(typeof vectorLiteral).toBe("string"); expect((vectorLiteral as string).slice(1, -1).split(",")).toHaveLength(EMBEDDING_DIMS); expect((vectorLiteral as string).slice(1, -1).split(",").every((n) => Number.isFinite(Number(n)))).toBe(true); expect(h.tenantOrgs).toContain("org-a");
  });

  it("product updates are scoped to authenticated org; Organization B cannot access/update Organization A", async () => {
    const h = harness({ orgId: "org-b", db: () => ({ rowCount: 0, rows: [] }) }); const result = await h.tool("set_product_description").handler({ product_id: "prod-a", description: "x" }); expect(result.isError).toBe(true);
    const select = h.queries.find((q) => q.sql.includes("SELECT product_id FROM products"))!; expect(select.params).toEqual(["prod-a", "org-b"]); expect(select.params).not.toContain("org-a"); expect(select.sql).toContain("org_id=$2"); expect(h.tenantOrgs).toEqual(["org-b"]); expect(h.queries.some((q) => q.sql.includes("UPDATE products SET description="))).toBe(false);
  });

  it("rejects unauthenticated-organization input + non-admin; errors are safe", async () => {
    expect(SetProductDescriptionInput.safeParse({ product_id: "prod-a", description: "x", org_id: "org-a" }).success).toBe(false);
    const h = harness({ admin: false }); const result = await h.tool("set_product_description").handler({ product_id: "prod-a", description: "x" }); expect(result.isError).toBe(true); expect(h.queries).toHaveLength(0);
  });
});

describe("find_products compatibility", () => {
  it("NULL embeddings remain excluded; valid embeddings can be returned; existing query + tenant shape unchanged", async () => {
    const empty = harness({ db: () => ({ rowCount: 0, rows: [] }) }); const emptyResult = await empty.tool("find_products").handler({ query: "x" }); expect(emptyResult.isError).not.toBe(true); expect(emptyResult.structuredContent?.products).toEqual([]); const sql = empty.queries[0]?.sql ?? ""; expect(sql).toContain("FROM products"); expect(sql).toContain("org_id=$2"); expect(sql).toContain("description_embedding IS NOT NULL"); expect(sql).toContain("description_embedding <=> $1::vector"); expect(sql).toContain("LIMIT 5"); expect(sql).not.toMatch(/ILIKE|LIKE|to_tsvector/i); expect(empty.queries[0]?.params[1]).toBe("org-a");
    const populated = harness({ db: (s) => s.includes("FROM products") ? { rowCount: 1, rows: [{ product_id: "prod-a", name: "A", description: "x", similarity: 0.9 }] } : { rowCount: 0, rows: [] } }); const result = await populated.tool("find_products").handler({ query: "x" }); expect(result.structuredContent?.products).toEqual([{ product_id: "prod-a", name: "A", description: "x", similarity: 0.9 }]);
  });
});
