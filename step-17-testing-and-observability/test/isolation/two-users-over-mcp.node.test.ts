// Step 17 — CROSS-USER ISOLATION OVER MCP, AS TWO TEST USERS. No database required (in-memory tenant-enforcing
// SqlClient); the REAL-Postgres equivalents live in test/tenancy (DB-gated). We build TWO separate MCP servers,
// one per test user, and prove user-one can NEVER see user-two's data, and vice versa.
//
// Two test users:
//   user-one  → org-one   (member)
//   user-two  → org-two   (member)
// Org sales data is company-scoped; one user's org can never read another's rows, and NO tool accepts an
// org/user id — you cannot ask for someone else's data because there is no input to name it.
import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "../../src/sales/sales.js";
import type { SqlClient, QueryResultLike } from "../../src/tenant/db.js";

const USER_ONE = { userId: "user-one", orgId: "org-one", role: "member" as const };
const USER_TWO = { userId: "user-two", orgId: "org-two", role: "member" as const };

// per-company customers; user-two's rows live in org-two, invisible to org-one under app.tenant_id
const CUSTOMERS = [
  { org_id: "org-one", customer_id: "cust-1", name: "Org One Customer", email: "secret-one@org-one.example", city: "Lisbon", orders: 3, revenue: 999 },
  { org_id: "org-two", customer_id: "cust-2", name: "Org Two Customer", email: "secret-two@org-two.example", city: "Porto", orders: 7, revenue: 4242 },
];

/** In-memory tenant-enforcing client: behaves like RLS + forTenant; records org passed for every query. */
class FakeTenantDb implements SqlClient {
  tenant: string | null = null;
  readonly seenOrgs: string[] = [];
  readonly seenSql: string[] = [];
  async query(text: string, params?: unknown[]): Promise<QueryResultLike> {
    if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") return { rows: [] };
    if (text.includes("set_config")) { this.tenant = String(params?.[0] ?? ""); return { rows: [{ set_config: this.tenant }] }; }
    // every business query is org-scoped; org = bound param $1; ALSO filter by current tenant (RLS-like)
    const org = String(params?.[0] ?? this.tenant ?? "");
    this.seenOrgs.push(org);
    this.seenSql.push(text);
    const visible = CUSTOMERS.filter((c) => c.org_id === org && c.org_id === this.tenant);
    return { rows: visible };
  }
}

function buildServer(caller: { userId: string; orgId: string; role: "member" | "admin" }, db: SqlClient): McpServer {
  const server = new McpServer({ name: "two-user-isolation", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
  registerSalesTools(server, db, caller);
  return server;
}

async function call(server: McpServer, name: string, args: Record<string, unknown>) {
  const reg = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
  return (server as unknown as { executeToolHandler(t: unknown, a: unknown, c: unknown): Promise<any> }).executeToolHandler(reg[name], args, {});
}

function registeredTools(server: McpServer): Array<{ name: string; inputSchema?: unknown }> {
  const reg = (server as unknown as { _registeredTools: Record<string, { inputSchema?: unknown }> })._registeredTools;
  return Object.entries(reg).map(([name, t]) => ({ name, inputSchema: t.inputSchema }));
}

const BEST_CUSTOMERS = { question: "best_customers" } as const;

describe("two test users over MCP: one user can't see another's data", () => {
  it("user-one sees only org-one data; user-two sees only org-two data", async () => {
    const dbOne = new FakeTenantDb();
    const dbTwo = new FakeTenantDb();
    const one = buildServer(USER_ONE, dbOne);
    const two = buildServer(USER_TWO, dbTwo);

    const r1 = await call(one, "answer_business_question", BEST_CUSTOMERS);
    const r2 = await call(two, "answer_business_question", BEST_CUSTOMERS);

    expect(r1.isError).not.toBe(true);
    expect(r2.isError).not.toBe(true);

    const s1 = JSON.stringify(r1.structuredContent ?? r1);
    const s2 = JSON.stringify(r2.structuredContent ?? r2);

    // user-one sees own company data, NOT user-two's
    expect(s1).toContain("org-one");
    expect(s1).toContain("secret-one@org-one.example");
    expect(s1).not.toContain("org-two");
    expect(s1).not.toContain("secret-two@org-two.example");
    expect(s1).not.toContain("Org Two Customer");

    // user-two sees own company data, NOT user-one's
    expect(s2).toContain("org-two");
    expect(s2).toContain("secret-two@org-two.example");
    expect(s2).not.toContain("org-one");
    expect(s2).not.toContain("secret-one@org-one.example");
    expect(s2).not.toContain("Org One Customer");

    // tenant set per transaction to the CALLER's org, never anything else
    expect(dbOne.tenant).toBe("org-one");
    expect(dbTwo.tenant).toBe("org-two");
    expect(dbOne.seenOrgs.every((o) => o === "org-one")).toBe(true);
    expect(dbTwo.seenOrgs.every((o) => o === "org-two")).toBe(true);
  });

  it("user-one cannot reach user-two's org by injecting org_id/user_id in tool arguments", async () => {
    const dbOne = new FakeTenantDb();
    const one = buildServer(USER_ONE, dbOne);
    // attempt to smuggle identity: strict schemas reject unknown keys; either way NOTHING of org-two is returned
    const res = await call(one, "answer_business_question", { ...BEST_CUSTOMERS, org_id: "org-two", user_id: "user-two", orgId: "org-two" });
    const s = JSON.stringify(res.structuredContent ?? res);
    expect(s).not.toContain("org-two");
    expect(s).not.toContain("secret-two@org-two.example");
    // and no SQL was ever scoped to org-two
    expect(dbOne.seenOrgs.every((o) => o === "org-one")).toBe(true);
    expect(dbOne.tenant === "org-one" || dbOne.tenant === null).toBe(true);
  });

  it("no tool input schema contains any org/user identity key (two-user servers)", () => {
    const one = buildServer(USER_ONE, new FakeTenantDb());
    const tools = registeredTools(one);
    expect(tools.length).toBeGreaterThan(0);
    const forbidden = /org_id|orgId|organization|organizationId|user_id|userId|tenant_id|tenantId/;
    for (const t of tools) {
      const s = JSON.stringify(t.inputSchema ?? {});
      expect(s, t.name).not.toMatch(forbidden);
    }
  });

  it("identical query as two users in DIFFERENT orgs returns disjoint results; nothing cross-tenant", async () => {
    const one = buildServer(USER_ONE, new FakeTenantDb());
    const two = buildServer(USER_TWO, new FakeTenantDb());
    const r1 = await call(one, "answer_business_question", BEST_CUSTOMERS);
    const r2 = await call(two, "answer_business_question", BEST_CUSTOMERS);
    const rows1 = ((r1.structuredContent ?? {}) as { rows?: unknown[] }).rows ?? [];
    const rows2 = ((r2.structuredContent ?? {}) as { rows?: unknown[] }).rows ?? [];
    const orgs1 = rows1.map((r) => (r as { org_id?: string }).org_id);
    const orgs2 = rows2.map((r) => (r as { org_id?: string }).org_id);
    expect(orgs1.every((o) => o === "org-one")).toBe(true);
    expect(orgs2.every((o) => o === "org-two")).toBe(true);
    expect(orgs1.filter((o) => orgs2.includes(o))).toEqual([]); // disjoint
  });
});
