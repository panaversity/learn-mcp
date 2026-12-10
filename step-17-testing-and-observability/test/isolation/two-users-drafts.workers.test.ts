// Step 17 — PER-USER ISOLATION OVER MCP IN THE WORKERS RUNTIME, AS TWO TEST USERS IN THE SAME COMPANY.
// Drafts + rate limits live in a per-user Durable Object named ONLY via tenantObjectName(org,user). user-one's
// draft is invisible to user-two (and vice versa); identity is verified, never tool input; membership re-checked.
import { describe, it, expect, beforeAll } from "vitest";
import { env } from "cloudflare:test";
import { McpServer } from "@modelcontextprotocol/server";
import { registerUserStateTools, type UserStateEnv } from "../../src/durable-objects.js";
import type { TenantContext } from "../../src/tenant/tenant.js";
import type { UserState } from "../../src/user-state.js";

const ORG = "org-two-user-test";
const USER_ONE: TenantContext = { userId: "user-one", orgId: ORG, role: "member" };
const USER_TWO: TenantContext = { userId: "user-two", orgId: ORG, role: "member" };

async function seed() {
  const db = env.AUTH_DB;
  await db.prepare(`INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`).bind(ORG, "Two User Org", "two-user-org", "2026-01-01").run();
  await db.prepare(`INSERT OR IGNORE INTO "user" (id, name, email, createdAt) VALUES (?, ?, ?, ?)`).bind("user-one", "User One", "user-one@example.test", "2026-01-01").run();
  await db.prepare(`INSERT OR IGNORE INTO "user" (id, name, email, createdAt) VALUES (?, ?, ?, ?)`).bind("user-two", "User Two", "user-two@example.test", "2026-01-01").run();
  await db.prepare(`INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind("m-one", ORG, "user-one", "member", "2026-01-01").run();
  await db.prepare(`INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind("m-two", ORG, "user-two", "member", "2026-01-01").run();
}

function buildServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "two-user-drafts", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
  const stateEnv: UserStateEnv = { DURABLE_OBJECT: env.DURABLE_OBJECT as DurableObjectNamespace<UserState>, AUTH_DB: env.AUTH_DB };
  // connect is only used by submit_draft (not exercised here); a dummy that would fail loudly if used
  registerUserStateTools(server, stateEnv, tenant, async () => { throw new Error("connect not available in this test"); });
  return server;
}

async function call(server: McpServer, name: string, args: Record<string, unknown>) {
  const reg = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
  return (server as unknown as { executeToolHandler(t: unknown, a: unknown, c: unknown): Promise<any> }).executeToolHandler(reg[name], args, {});
}

beforeAll(seed);

describe("two test users in the same company over MCP: per-user data is isolated", () => {
  it("user-one's draft is not visible to user-two (and vice versa)", async () => {
    const one = buildServer(USER_ONE);
    const two = buildServer(USER_TWO);

    // user-one adds to their draft
    const added = await call(one, "add_to_draft", { product_id: "prod-1", quantity: 2 });
    expect(added.isError).not.toBe(true);

    // user-one sees own draft
    const oneView = await call(one, "view_draft", {});
    expect(JSON.stringify(oneView.structuredContent ?? oneView)).toContain("prod-1");

    // user-two does NOT see user-one's draft
    const twoView = await call(two, "view_draft", {});
    const twoText = JSON.stringify(twoView.structuredContent ?? twoView);
    expect(twoText).not.toContain("prod-1");
    expect(twoText).toContain("null"); // empty draft

    // user-two has their own independent draft
    await call(two, "add_to_draft", { product_id: "prod-9", quantity: 1 });
    const twoView2 = await call(two, "view_draft", {});
    expect(JSON.stringify(twoView2.structuredContent ?? twoView2)).toContain("prod-9");
    expect(JSON.stringify(twoView2.structuredContent ?? twoView2)).not.toContain("prod-1");

    // user-one's draft unchanged
    const oneView2 = await call(one, "view_draft", {});
    expect(JSON.stringify(oneView2.structuredContent ?? oneView2)).toContain("prod-1");
    expect(JSON.stringify(oneView2.structuredContent ?? oneView2)).not.toContain("prod-9");
  });

  it("no identity is accepted as tool input; cannot name another user/org", async () => {
    const one = buildServer(USER_ONE);
    const reg = (one as unknown as { _registeredTools: Record<string, { inputSchema?: unknown }> })._registeredTools;
    for (const [name, t] of Object.entries(reg)) {
      const s = JSON.stringify(t.inputSchema ?? {});
      expect(s, name).not.toMatch(/org_id|orgId|organization|organizationId|user_id|userId|tenant/);
    }
    // passing user_id/org_id to view_draft is rejected or ignored; still returns OWN (empty) draft, not user-two's
    const res = await call(one, "view_draft", { user_id: "user-two", org_id: "org-two-user-test", userId: "user-two" });
    expect(JSON.stringify(res.structuredContent ?? res)).not.toContain("prod-9");
  });

  it("per-user rate limits are independent across users", async () => {
    const one = buildServer(USER_ONE);
    const two = buildServer(USER_TWO);
    // a write call by user-one doesn't consume user-two's rate budget; both can write
    const a = await call(one, "add_to_draft", { product_id: "prod-x", quantity: 1 });
    const b = await call(two, "add_to_draft", { product_id: "prod-y", quantity: 1 });
    expect(a.isError).not.toBe(true);
    expect(b.isError).not.toBe(true);
  });
});
