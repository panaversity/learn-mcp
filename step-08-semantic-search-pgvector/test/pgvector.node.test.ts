// Step 08 — REAL-Postgres/pgvector tests (no mocks). Requires the local pgvector test DB from globalSetup.
// Proves: the migration installs vector(1024) + forced RLS; search cites document + line; it abstains when
// nothing is close enough; and one company's search can never return another company's passage (RLS + org filter).
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { connect, connectorUrl, ownerUrl } from "./pg-client.js";
import { forTenant } from "../src/sales/db.js";
import { splitPassages, testEmbed, toVectorLiteral } from "../src/sales/embed.js";
import {
  ABSTAIN_MESSAGE,
  SIMILARITY_THRESHOLD,
  findProductsByMeaning,
  registerVectorTools,
  replacePolicyDocument,
  searchPolicyPassages,
} from "../src/sales/pgvector.js";
import type { TenantRouter } from "../src/tenant/router.js";
import type { TenantContext } from "../src/tenant/tenant.js";

const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";

let connector: pg.Client;
let owner: pg.Client;

const POLICIES_A: Record<string, string> = {
  discounts: "1. New customers may receive a discount up to 10 percent.\n2. Our discount limit is 10 percent; no larger discounts without manager approval.",
  returns: "1. Returns are accepted on opened items within 30 days with a receipt.\n2. Refunds are issued within 14 days.",
  credit: "1. Credit terms are net-30; payment due 30 days after invoice.",
};
const POLICIES_B: Record<string, string> = {
  discounts: "1. New customers may receive a discount up to 5 percent.\n2. Our discount limit is 5 percent; no larger discounts without manager approval.",
  returns: "1. Returns are accepted on opened items within 14 days with a receipt.\n2. Refunds are issued within 7 days.",
  credit: "1. Credit terms are net-15; payment due 15 days after invoice.",
};

function embeddedPassages(content: string) {
  return splitPassages(content).map((p) => ({ ...p, embedding: toVectorLiteral(testEmbed(p.content)) }));
}

async function seedPolicies(orgId: string, docs: Record<string, string>) {
  for (const [documentId, content] of Object.entries(docs)) {
    await forTenant({ orgId, db: connector }, (db) =>
      replacePolicyDocument(db, orgId, { documentId, title: documentId, content }, embeddedPassages(content)),
    );
  }
}

async function setProductDescription(orgId: string, productId: string, description: string) {
  await forTenant({ orgId, db: connector }, async (db) => {
    await db.query(
      `UPDATE products SET description=$1, description_embedding=$2::vector WHERE org_id=$3 AND product_id=$4`,
      [description, toVectorLiteral(testEmbed(description)), orgId, productId],
    );
  });
}

beforeAll(async () => {
  connector = await connect(connectorUrl());
  owner = await connect(ownerUrl());
  await seedPolicies(ORG_A, POLICIES_A);
  await seedPolicies(ORG_B, POLICIES_B);

  // Products by meaning: one cold-storage product for company A, an unrelated one for company B.
  const coldDescription = "Vaccine Fridge: keeps vaccines at a safe cold temperature for storage.";
  await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
    await db.query(
      `INSERT INTO products (org_id, product_id, name, category_id, unit_price, description, description_embedding)
       VALUES ($1,'prod-cold','Vaccine Fridge','cat-hw',499.00,$2,$3::vector)
       ON CONFLICT (org_id, product_id) DO UPDATE SET description=EXCLUDED.description, description_embedding=EXCLUDED.description_embedding`,
      [ORG_A, coldDescription, toVectorLiteral(testEmbed(coldDescription))],
    );
  });
  await setProductDescription(ORG_B, "prod-1", "A garden hose for outdoor watering.");
});

afterAll(async () => {
  await connector?.end().catch(() => {});
  await owner?.end().catch(() => {});
});

// `any`: @modelcontextprotocol/server@2.4.0 does not type its private tool registry / handler executor; the
// existing integration tests in this step read `_registeredTools` the same way. Test-only introspection.
function toolsOf(server: McpServer): Array<{ name: string; annotations?: any; inputSchema?: any }> {
  const reg = (server as any)._registeredTools as Record<string, { name?: string; annotations?: any; inputSchema?: any }>;
  return Object.entries(reg).map(([name, t]) => ({ name, annotations: t.annotations, inputSchema: t.inputSchema }));
}

async function call(server: McpServer, name: string, args: Record<string, unknown>) {
  const reg = (server as any)._registeredTools as Record<string, any>;
  return (server as any).executeToolHandler(reg[name], args, {});
}

function serverFor(orgId: string, role: "member" | "admin"): McpServer {
  const server = new McpServer({ name: "step08-test", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
  const caller: TenantContext = { userId: "user-test", orgId, role, tier: "shared" };
  const router: TenantRouter = {
    connectFor: async () => () => connect(connectorUrl()),
    forTenant: (ctx, fn) => forTenant({ orgId: ctx.orgId, db: connector }, fn),
  };
  registerVectorTools(server, router, caller, async (text) => testEmbed(text), async () => role === "admin");
  return server;
}

describe("Step 08 migration and pgvector configuration", () => {
  it("installs pgvector and stores embeddings as vector(1024)", async () => {
    const ext = await owner.query(`SELECT extversion FROM pg_extension WHERE extname='vector'`);
    expect(ext.rows).toHaveLength(1);
    expect(Number(ext.rows[0].extversion.split(".")[0])).toBeGreaterThanOrEqual(0);

    for (const [table, column] of [
      ["policy_passages", "embedding"],
      ["products", "description_embedding"],
    ]) {
      const r = await owner.query(
        `SELECT format_type(a.atttypid, a.atttypmod) AS type
           FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attname = $2`,
        [`public.${table}`, column],
      );
      expect(r.rows[0]?.type, `${table}.${column}`).toBe("vector(1024)");
    }
  });

  it("seeds sample product descriptions despite FORCE RLS (migration sets app.tenant_id)", async () => {
    // Read tenant-scoped: the table owner has FORCE RLS too, so even the owner sees rows only for one org.
    const rows = await forTenant({ orgId: ORG_A, db: owner }, async (db) => {
      const r = await db.query(
        `SELECT product_id, description FROM products WHERE org_id='org-demo' AND product_id IN ('prod-1','prod-2') ORDER BY product_id`,
      );
      return r.rows as Array<{ product_id: string; description: string | null }>;
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.description, row.product_id).toBeTruthy();
  });

  it("forces RLS on both new tables and gives the connector no TRUNCATE", async () => {
    const flags = await owner.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relname IN ('policy_documents','policy_passages')`,
    );
    expect(flags.rows).toHaveLength(2);
    for (const row of flags.rows) {
      expect(row.relrowsecurity, `${row.relname} RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} FORCE`).toBe(true);
    }
    const trunc = await owner.query(`SELECT has_table_privilege('stockroom_connector',$1,'TRUNCATE') AS t`, ["public.policy_passages"]);
    expect(trunc.rows[0].t).toBe(false);
    const idx = await owner.query(`SELECT indexdef FROM pg_indexes WHERE tablename IN ('policy_passages','products')`);
    expect(idx.rows.map((r: { indexdef: string }) => r.indexdef).join(" ")).toContain("hnsw");
  });
});

describe("search_sales_policy: cite or abstain", () => {
  it("returns the matching rule with document + line + similarity", async () => {
    const result = await forTenant({ orgId: ORG_A, db: connector }, (db) =>
      searchPolicyPassages(db, ORG_A, testEmbed("What is my discount limit?")),
    );
    expect(result.abstained).toBe(false);
    expect(result.passages.length).toBeGreaterThan(0);
    expect(result.passages.length).toBeLessThanOrEqual(3);
    for (const p of result.passages) {
      expect(p.document).toBeTruthy();
      expect(Number.isInteger(p.line)).toBe(true);
      expect(p.line).toBeGreaterThanOrEqual(1);
      expect(p.similarity).toBeGreaterThanOrEqual(SIMILARITY_THRESHOLD);
    }
    expect(result.passages.some((p) => p.document_id === "discounts" && p.content.includes("10 percent"))).toBe(true);
  });

  it("abstains instead of citing the closest wrong rule for an off-topic question", async () => {
    const result = await forTenant({ orgId: ORG_A, db: connector }, (db) =>
      searchPolicyPassages(db, ORG_A, testEmbed("What's the airspeed velocity of an unladen swallow?")),
    );
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
    expect(result.message).toBe(ABSTAIN_MESSAGE);
  });
});

describe("tenant isolation: one company's search never returns another company's passage", () => {
  it("search as org-demo only returns org-demo passages, even at threshold 0", async () => {
    const result = await forTenant({ orgId: ORG_A, db: connector }, (db) =>
      searchPolicyPassages(db, ORG_A, testEmbed("5 percent discount net-15"), { threshold: 0 }),
    );
    expect(result.passages.length).toBeGreaterThan(0);
    const text = result.passages.map((p) => p.content).join(" ");
    expect(text).not.toContain("5 percent");
    expect(text).not.toContain("net-15");
    expect(text).not.toContain("within 14 days with a receipt");
  });

  it("RLS hides org-other rows even when the query has no org filter", async () => {
    const seen = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const all = await db.query(`SELECT org_id FROM policy_passages`);
      const other = await db.query(`SELECT count(*)::int AS n FROM policy_passages WHERE org_id=$1`, [ORG_B]);
      return { orgs: new Set(all.rows.map((r: { org_id: string }) => r.org_id)), other: other.rows[0].n };
    });
    expect([...seen.orgs]).toEqual([ORG_A]);
    expect(seen.other).toBe(0);
  });

  it("cannot INSERT a passage for another company (RLS WITH CHECK)", async () => {
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, (db) =>
        db.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1,'discounts',99,'cross-tenant leak',$2::vector)`,
          [ORG_B, toVectorLiteral(testEmbed("cross-tenant leak"))],
        ),
      ),
    ).rejects.toThrow();
    const leaked = await forTenant({ orgId: ORG_B, db: connector }, (db) =>
      db.query(`SELECT count(*)::int AS n FROM policy_passages WHERE line=99 AND content='cross-tenant leak'`),
    );
    expect(leaked.rows[0].n).toBe(0);
  });
});

describe("find_products: products by meaning, scoped to the company", () => {
  it("finds the cold-storage product for org-demo and never org-other's product", async () => {
    const hits = await forTenant({ orgId: ORG_A, db: connector }, (db) =>
      findProductsByMeaning(db, ORG_A, testEmbed("keeping vaccines cold")),
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].product_id).toBe("prod-cold");
    expect(JSON.stringify(hits)).not.toContain("garden hose");
  });
});

describe("MCP tool wiring", () => {
  it("registers the three Step 08 tools with correct annotations and no tenant input fields", () => {
    const server = serverFor(ORG_A, "member");
    const tools = toolsOf(server);
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["search_sales_policy", "find_products", "add_policy_document"]));

    for (const name of ["search_sales_policy", "find_products"]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
    }
    const add = tools.find((x) => x.name === "add_policy_document")!;
    expect(add.annotations?.readOnlyHint).toBe(false);
    expect(add.annotations?.destructiveHint).toBe(true);

    for (const t of tools) {
      const schema = JSON.stringify(t.inputSchema ?? {});
      for (const forbidden of ["org_id", "orgId", "userId", "organization"]) expect(schema, t.name).not.toContain(forbidden);
    }
  });

  it("calls search_sales_policy and find_products through the MCP handler", async () => {
    const server = serverFor(ORG_A, "member");
    const search = await call(server, "search_sales_policy", { query: "Can I return an opened item?" });
    expect(search.isError).not.toBe(true);
    expect(search.structuredContent?.abstained).toBe(false);
    expect(search.structuredContent?.passages?.length).toBeGreaterThan(0);

    const products = await call(server, "find_products", { query: "keeping vaccines cold" });
    expect(products.isError).not.toBe(true);
    expect(products.structuredContent?.products?.[0]?.product_id).toBe("prod-cold");
  });

  it("add_policy_document rejects members and lets admins replace a document atomically", async () => {
    const content = "1. Express shipping takes two days.";
    const denied = await call(serverFor(ORG_A, "member"), "add_policy_document", {
      document_id: "shipping", title: "Shipping", content,
    });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied)).toContain("FORBIDDEN");

    const admin = serverFor(ORG_A, "admin");
    const first = await call(admin, "add_policy_document", { document_id: "shipping", title: "Shipping", content });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({ document_id: "shipping", passages: 1, replaced: false });

    const second = await call(admin, "add_policy_document", {
      document_id: "shipping", title: "Shipping", content: "1. Express shipping takes two days.\n2. Overnight shipping takes one day.",
    });
    expect(second.structuredContent).toMatchObject({ document_id: "shipping", passages: 2, replaced: true });

    const found = await call(serverFor(ORG_A, "member"), "search_sales_policy", { query: "express shipping takes how many days" });
    expect(found.isError).not.toBe(true);
    expect(JSON.stringify(found)).toContain("Express shipping takes two days.");
  });
});
