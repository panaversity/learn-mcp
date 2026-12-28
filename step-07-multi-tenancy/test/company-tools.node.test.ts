// Step 07 company tools: tenant-scoped settings/members through the real tool handlers.
// Real local PostgreSQL for company_settings (RLS + forTenant); in-memory D1/KV doubles for auth rows and cache.
// Proves: no org/user input; admin re-check; KV key is org-scoped; updating one setting does not reset another;
// invite/remove are scoped to the caller's company; members get a 403-style error.
import { afterAll, beforeAll, beforeEach, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { registerCompanyTools } from "../src/tools/company.js";
import { createTenantRouter } from "../src/tenant/router.js";
import { forTenant } from "../src/sales/db.js";
import { connect, connectorUrl } from "./pg-client.js";

const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";
const NOW = "2026-12-05T00:00:00.000Z";

interface MemberRow { id: string; organizationId: string; userId: string; role: string; createdAt: string }
interface CompanyRow { organizationId: string; name: string; role: string }

interface AuthState {
  members: MemberRow[];
  companies: CompanyRow[];
  invitations: unknown[][];
  deletes: unknown[][];
}

function authState(roleA = "admin", roleB = "admin"): AuthState {
  return {
    members: [
      { id: "m-admin", organizationId: ORG_A, userId: "admin", role: roleA, createdAt: NOW },
      { id: "m-user-a", organizationId: ORG_A, userId: "user-a", role: "member", createdAt: NOW },
      { id: "m-user-b", organizationId: ORG_B, userId: "user-b", role: roleB, createdAt: NOW },
    ],
    companies: [
      { organizationId: ORG_A, name: "Demo Co", role: roleA },
      { organizationId: ORG_B, name: "Other Co", role: roleB },
    ],
    invitations: [],
    deletes: [],
  };
}

function authDb(state: AuthState): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>(): Promise<T | null> {
              if (sql.includes("FROM member") && sql.includes("userId = ?") && sql.includes("organizationId = ?")) {
                const [userId, organizationId] = args as string[];
                return (state.members.find((m) => m.userId === userId && m.organizationId === organizationId) ?? null) as T | null;
              }
              return null;
            },
            async all<T>(): Promise<{ results: T[] }> {
              if (sql.includes("JOIN organization")) return { results: state.companies as T[] };
              return { results: [] as T[] };
            },
            async run(): Promise<{ success: true; meta: { changes: number } }> {
              if (sql.includes("INSERT INTO invitation")) state.invitations.push(args);
              if (sql.includes("DELETE FROM member")) {
                state.deletes.push(args);
                const [memberId, orgId] = args as string[];
                const before = state.members.length;
                state.members = state.members.filter((m) => !(m.id === memberId && m.organizationId === orgId));
                return { success: true, meta: { changes: before - state.members.length } };
              }
              return { success: true, meta: { changes: 0 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

interface FakeKv extends KVNamespace { store: Map<string, string> }

function fakeKv(): FakeKv {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string, type?: string) {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === "json" ? JSON.parse(raw) : raw;
    },
    async put(key: string, value: string) { store.set(key, value); },
    async delete(key: string) { store.delete(key); },
  } as unknown as FakeKv;
}

type Caller = { userId: string; orgId: string; role: string; tier?: "shared" | "enterprise" };

let connector: pg.Client;

beforeAll(async () => { connector = await connect(connectorUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); });

beforeEach(async () => {
  for (const org of [ORG_A, ORG_B]) {
    await forTenant({ orgId: org, db: connector }, async (db) => {
      await db.query(`DELETE FROM company_settings WHERE org_id=$1`, [org]);
    });
  }
});

function serverFor(state: AuthState, kv: FakeKv, caller: Caller): McpServer {
  const server = new McpServer({ name: "step07-company-tools", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
  const router = createTenantRouter({ HYPERDRIVE: { connectionString: connectorUrl() } });
  registerCompanyTools(server, authDb(state), kv, router, caller);
  return server;
}

function tools(server: McpServer): Record<string, any> {
  return (server as any)._registeredTools as Record<string, any>;
}

async function call(server: McpServer, name: string, args: Record<string, unknown> = {}) {
  return (server as any).executeToolHandler(tools(server)[name], args, {});
}

async function settingsRow(org: string) {
  return forTenant({ orgId: org, db: connector }, async (db) => {
    const r = await db.query(`SELECT currency, fiscal_year_start::int AS fiscal_year_start, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id=$1`, [org]);
    return (r.rows[0] ?? null) as { currency: string; fiscal_year_start: number; sales_threshold: number } | null;
  });
}

describe("company tools: schemas and annotations", () => {
  it("registers all five company tools and accepts no company/user ID input", () => {
    const server = serverFor(authState(), fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const registered = tools(server);
    expect(Object.keys(registered)).toEqual(expect.arrayContaining([
      "list_my_companies", "get_company_settings", "update_company_settings", "invite_member", "remove_member",
    ]));
    for (const tool of Object.values(registered)) {
      const schema = JSON.stringify(tool.inputSchema ?? {});
      expect(schema).not.toMatch(/orgId|org_id|organizationId|organization_id|userId|user_id/);
    }
    expect(registered.update_company_settings.annotations.readOnlyHint).toBe(false);
    expect(registered.invite_member.annotations.readOnlyHint).toBe(false);
    expect(registered.remove_member.annotations.destructiveHint).toBe(true);
    expect(registered.get_company_settings.annotations.readOnlyHint).toBe(true);
  });
});

describe("company tools: list_my_companies and settings", () => {
  it("lists only the signed-in user's companies and reports the active company", async () => {
    const server = serverFor(authState(), fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(server, "list_my_companies");
    expect(res.isError).not.toBe(true);
    expect(res.structuredContent.activeOrgId).toBe(ORG_A);
    expect(res.structuredContent.companies.map((c: CompanyRow) => c.organizationId)).toEqual([ORG_A, ORG_B]);
    expect(res.structuredContent.note).toMatch(/reconnect/i);
  });

  it("returns defaults, caches under org:<orgId>:settings, and never shares a key with another company", async () => {
    const kv = fakeKv();
    const serverA = serverFor(authState(), kv, { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(serverA, "get_company_settings");
    expect(res.structuredContent).toEqual({ orgId: ORG_A, currency: "USD", fiscalYearStart: 1, salesThreshold: 0 });
    expect([...kv.store.keys()]).toEqual([`org:${ORG_A}:settings`]);

    const serverB = serverFor(authState(), kv, { userId: "user-b", orgId: ORG_B, role: "admin", tier: "shared" });
    const resB = await call(serverB, "get_company_settings");
    expect(resB.structuredContent.orgId).toBe(ORG_B);
    expect(kv.store.has(`org:${ORG_A}:settings`)).toBe(true);
    expect(kv.store.has(`org:${ORG_B}:settings`)).toBe(true);
    expect(kv.store.get(`org:${ORG_A}:settings`)).not.toBe(kv.store.get(`org:${ORG_B}:settings`));
  });

  it("member cannot update settings; no row is written", async () => {
    const state = authState("member");
    const server = serverFor(state, fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(server, "update_company_settings", { salesThreshold: 500 });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/FORBIDDEN/);
    expect(await settingsRow(ORG_A)).toBeNull();
  });

  it("admin updates all settings, then updating one field leaves the others unchanged", async () => {
    const kv = fakeKv();
    const server = serverFor(authState(), kv, { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });

    const first = await call(server, "update_company_settings", { currency: "EUR", fiscalYearStart: 4, salesThreshold: 1000 });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({ orgId: ORG_A, currency: "EUR", fiscalYearStart: 4, salesThreshold: 1000 });

    // populate the cache, then update only the threshold: currency/fiscal year must not reset
    await call(server, "get_company_settings");
    expect(kv.store.has(`org:${ORG_A}:settings`)).toBe(true);

    const second = await call(server, "update_company_settings", { salesThreshold: 2000 });
    expect(second.isError).not.toBe(true);
    expect(second.structuredContent).toMatchObject({ orgId: ORG_A, currency: "EUR", fiscalYearStart: 4, salesThreshold: 2000 });
    expect(kv.store.has(`org:${ORG_A}:settings`)).toBe(false); // cache cleared on update
    expect(await settingsRow(ORG_A)).toMatchObject({ currency: "EUR", fiscal_year_start: 4, sales_threshold: 2000 });

    const read = await call(server, "get_company_settings");
    expect(read.structuredContent).toMatchObject({ currency: "EUR", fiscalYearStart: 4, salesThreshold: 2000 });
  });

  it("two companies keep independent settings rows", async () => {
    const serverA = serverFor(authState(), fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const serverB = serverFor(authState(), fakeKv(), { userId: "user-b", orgId: ORG_B, role: "admin", tier: "shared" });
    await call(serverA, "update_company_settings", { currency: "EUR", salesThreshold: 10 });
    await call(serverB, "update_company_settings", { currency: "GBP", salesThreshold: 20 });
    expect(await settingsRow(ORG_A)).toMatchObject({ currency: "EUR", sales_threshold: 10 });
    expect(await settingsRow(ORG_B)).toMatchObject({ currency: "GBP", sales_threshold: 20 });
  });
});

describe("company tools: invite and remove members", () => {
  it("member cannot invite or remove; nothing is written", async () => {
    const state = authState("member");
    const server = serverFor(state, fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const invite = await call(server, "invite_member", { email: "new@example.com" });
    const remove = await call(server, "remove_member", { memberId: "m-user-b" });
    expect(invite.isError).toBe(true);
    expect(remove.isError).toBe(true);
    expect(invite.content[0].text).toMatch(/FORBIDDEN/);
    expect(remove.content[0].text).toMatch(/FORBIDDEN/);
    expect(state.invitations).toHaveLength(0);
    expect(state.deletes).toHaveLength(0);
  });

  it("admin invite is scoped to the caller's company; email is normalized; no email is sent", async () => {
    const state = authState();
    const server = serverFor(state, fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(server, "invite_member", { email: "New@Example.com", role: "admin" });
    expect(res.isError).not.toBe(true);
    expect(state.invitations).toHaveLength(1);
    const args = state.invitations[0];
    expect(args[1]).toBe(ORG_A); // organizationId comes from the verified context, never input
    expect(args[2]).toBe("new@example.com");
    expect(args[3]).toBe("admin");
    expect(args[4]).toBe("pending");
    expect(res.structuredContent.note).toMatch(/No email is sent/i);
  });

  it("admin remove is scoped to the caller's company; a removed member loses access", async () => {
    const state = authState();
    const server = serverFor(state, fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(server, "remove_member", { memberId: "m-user-a" });
    expect(res.isError).not.toBe(true);
    expect(state.deletes).toEqual([["m-user-a", ORG_A]]);
    expect(state.members.some((m) => m.id === "m-user-a")).toBe(false);
    expect(res.structuredContent).toEqual({ removedMemberId: "m-user-a", ok: true });
  });

  it("admin cannot remove a member of another company (delete is scoped to the caller's org)", async () => {
    const state = authState();
    const server = serverFor(state, fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(server, "remove_member", { memberId: "m-user-b" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/not found in your company/i);
    expect(state.members.some((m) => m.id === "m-user-b" && m.organizationId === ORG_B)).toBe(true);
  });

  it("admin cannot remove themselves", async () => {
    const state = authState();
    const server = serverFor(state, fakeKv(), { userId: "admin", orgId: ORG_A, role: "admin", tier: "shared" });
    const res = await call(server, "remove_member", { memberId: "m-admin" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/cannot remove yourself/i);
    expect(state.deletes).toHaveLength(0);
    expect(state.members.some((m) => m.id === "m-admin")).toBe(true);
  });
});
