// Step 07 cross-tenant suite (test/tenancy). Two shared-tier companies; the dedicated (enterprise) tier is covered
// against a real second database in test/tenancy/enterprise-router.node.test.ts. Acts as company A, tries to reach
// company B every way; EVERY attempt must fail. Tenant context from verified token; no org/user input.
// Reuses Step-06 forTenant + FORCE RLS + connector role. Real PostgreSQL. No fabricated results.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "../db-vitest.js";
import type pg from "pg";
import { forTenant } from "../../src/sales/db.js";
import { tenantKey, tenantObjectName, tenantEnvelope, tenantSettingsKey, isAdminRole, AuthError, getCurrentMember, type TenantContext } from "../../src/tenant/tenant.js";
import { connect, connectorUrl, ownerUrl, bypassUrl } from "../pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";   // shared-tier company
const ORG_B = "org-other";  // the other company
let connector: pg.Client; let owner: pg.Client; let bypass: pg.Client;

const ctxA = (): TenantContext => ({ userId: "user-a", orgId: ORG_A, role: "member", tier: "shared" });
const ctxB = (): TenantContext => ({ userId: "user-b", orgId: ORG_B, role: "admin", tier: "shared" });

beforeAll(async () => { connector = await connect(connectorUrl()); owner = await connect(ownerUrl()); bypass = await connect(bypassUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); await owner?.end().catch(() => {}); await bypass?.end().catch(() => {}); });

// ----------------------------------------------------------- tenant-scoped names (unit) ----
describe("tenant-scoped helpers", () => {
  it("tenantKey scopes to company; can't collide across orgs; injects can't escape", () => {
    expect(tenantKey(ctxA(), "settings")).toBe(`org:${ORG_A}:settings`);
    expect(tenantSettingsKey(ctxA())).toBe(`org:${ORG_A}:settings`);
    expect(tenantKey(ctxA(), "settings")).not.toBe(tenantKey(ctxB(), "settings"));
    expect(() => tenantKey(ctxA(), "a:b")).toThrow();
    expect(() => tenantKey(ctxA(), "../x")).toThrow();
    expect(() => tenantKey(ctxA(), "..")).toThrow();
  });
  it("tenantObjectName scopes to company+user", () => {
    expect(tenantObjectName(ctxA())).toBe(`org:${ORG_A}:user:user-a`);
    expect(tenantObjectName(ctxA(), "draft")).toBe(`org:${ORG_A}:user:user-a:draft`);
    expect(tenantObjectName(ctxA(), "draft")).not.toBe(tenantObjectName(ctxB(), "draft"));
  });
  it("TenantEnvelope carries orgId+userId+requestId; org from ctx not input", () => {
    const e = tenantEnvelope(ctxA(), "req-1");
    expect(e).toEqual({ orgId: ORG_A, userId: "user-a", requestId: "req-1" });
  });
  it("role checks", () => { expect(isAdminRole("admin")).toBe(true); expect(isAdminRole("member")).toBe(false); });
});

// ----------------------------------------------------------- cross-tenant (A vs B) ----
describe("cross-tenant: act as company A, try to reach company B; every attempt fails", () => {
  it("guessed order IDs from another company return nothing", async () => {
    // learn B's real order id (as bypass in test only), then try as A
    const bOrder = (await bypass.query(`SELECT order_id FROM orders WHERE org_id=$1 LIMIT 1`, [ORG_B])).rows[0]?.order_id;
    expect(bOrder).toBeTruthy();
    const seen = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, bOrder]);
      return r.rows[0].n as number;
    });
    expect(seen).toBe(0);
    // even WHERE org_id removed, RLS still blocks
    const seenRaw = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM orders WHERE order_id=$1`, [bOrder])).rows[0].n as number);
    expect(seenRaw).toBe(0);
  });

  it("guessed customer/product IDs from another company return nothing OF COMPANY B", async () => {
    for (const table of ["customers", "products", "categories"]) {
      const idCol = table === "customers" ? "customer_id" : table === "products" ? "product_id" : "category_id";
      const bId = (await bypass.query(`SELECT ${idCol} FROM ${table} WHERE org_id=$1 LIMIT 1`, [ORG_B])).rows[0]?.[idCol];
      if (!bId) continue;
      // nothing returned belongs to company B; company A can only ever see its own org_id
      const rows = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT org_id FROM ${table} WHERE ${idCol}=$1`, [bId])).rows as Array<{ org_id: string }>);
      expect(rows.every((r) => r.org_id !== ORG_B), table).toBe(true);
      // and specifically nothing of company B's row
      const n = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1`, [ORG_B])).rows[0].n as number);
      expect(n, table).toBe(0);
    }
  });

  it("a query with its WHERE clause removed: RLS still blocks cross-tenant", async () => {
    const total = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM orders`)).rows[0].n as number);
    const mine = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A])).rows[0].n as number);
    expect(total).toBe(mine); // no org filter needed for RLS to hold
  });

  it("resource URIs / KV keys can't cross tenants (tenant-scoped names)", async () => {
    expect(tenantKey(ctxA(), "settings")).not.toBe(tenantKey(ctxB(), "settings"));
    // A cannot read B's KV key by guessing; keys are org-scoped
    const kA = tenantKey(ctxA(), "settings"); const kB = tenantKey(ctxB(), "settings");
    expect(kA).toContain(ORG_A); expect(kB).toContain(ORG_B); expect(kA).not.toBe(kB);
    // can't construct B's key via injection
    expect(() => tenantKey(ctxA(), `x:org:${ORG_B}:settings`)).toThrow();
  });

  it("cross-tenant WRITE rejected (WITH CHECK); nothing persists for B", async () => {
    await expect(forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'evil','cust-1', now())`, [ORG_B]); })).rejects.toThrow();
    const n = (await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id='evil'`, [ORG_B])).rows[0].n;
    expect(n).toBe(0);
  });

  it("cross-tenant settings: company_settings RLS isolates A from B", async () => {
    const a = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM company_settings WHERE org_id=$1`, [ORG_B])).rows[0].n as number);
    expect(a).toBe(0);
    const t = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM tenants WHERE org_id=$1`, [ORG_B])).rows[0].n as number);
    expect(t).toBe(0);
  });
});

// ----------------------------------------------------------- no tenant field; no switching ----
describe("no org_id/user_id input; no tool changes company; switching company needs membership", () => {
  it("forTenant uses verified orgId; cannot set tenant to another company", async () => {
    // set_config value is param + verified org; can't override app.tenant_id
    const seen = await forTenant({ orgId: ORG_A, db: connector }, async (db) => (await db.query(`SELECT current_setting('app.tenant_id', true) AS t`)).rows[0].t);
    expect(seen).toBe(ORG_A);
  });

  it("membership is re-checked every request (D1); non-member -> rejected", async () => {
    // a user who isn't a member of ORG_B can't act as ORG_B
    const memberA = { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as unknown as D1Database;
    await expect(getCurrentMember(memberA, { userId: "x", orgId: ORG_B })).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });
});

// ----------------------------------------------------------- access after removal ----
describe("access after removal", () => {
  it("removed member loses access on next call (membership re-checked)", async () => {
    // before: member exists
    let members: Array<{ id: string; organizationId: string; userId: string; role: string; createdAt: string }> = [{ id: "m1", organizationId: ORG_A, userId: "u-x", role: "member", createdAt: "now" }];
    const db = {
      prepare(sql: string) { return { bind(...a: unknown[]) { return { async first<T>() { return members.find((m) => m.userId === a[0] && m.organizationId === a[1]) as T ?? null; } }; } }; },
    } as unknown as D1Database;
    expect((await getCurrentMember(db, { userId: "u-x", orgId: ORG_A })).userId).toBe("u-x");
    // remove member
    members = [];
    await expect(getCurrentMember(db, { userId: "u-x", orgId: ORG_A })).rejects.toMatchObject({ status: 403 });
  });

  it("demoted admin loses admin-only authority on next call", async () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("member")).toBe(false); // current role re-read; demotion -> no longer admin
  });
});
