import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callTool, postMcp, readBody } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

/**
 * Negative tests for the tenant context (prompt 3): the company comes only from
 * the verified token, and membership and role are re-checked on every request.
 * Each test acts as someone who should be refused, and passes only if they are.
 */

/** Removes a user from a company directly in D1, as an admin's "remove member" would. */
async function removeMember(user: SignedIn): Promise<void> {
  await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(user.userId, user.orgId).run();
}

async function setRole(user: SignedIn, role: "admin" | "member"): Promise<void> {
  await env.DB.prepare(`update "member" set "role" = ? where "userId" = ? and "organizationId" = ?`).bind(role, user.userId, user.orgId).run();
}

describe("tenant context: membership and role on every request", () => {
  it("a removed member's still-valid token is refused on the next call, for every tool", async () => {
    const user = await signIn("Removed Rahim");
    // Works while a member...
    expect((await callTool(user.token, "get_current_user")).result?.structuredContent?.companyId).toBe(user.orgId);

    await removeMember(user);

    // ...and is refused straight after, before any tool runs (so for data tools too).
    for (const tool of ["get_current_user", "list_company_members", "list_orders"]) {
      const res = await postMcp(user.token, "tools/call", { name: tool, arguments: {} }, tool);
      expect(res.status).toBe(403);
      expect(JSON.stringify(await readBody(res))).toContain("no longer a member");
    }
  });

  it("a demoted admin is refused an admin tool on the next call, while member tools still work", async () => {
    const admin = await signIn("Demoted Dina");
    const before = await callTool(admin.token, "list_company_members");
    expect(before.result?.isError).toBeFalsy();

    await setRole(admin, "member");

    const after = await callTool(admin.token, "list_company_members");
    expect(after.result?.isError).toBe(true);
    expect(after.result?.content?.[0]?.text).toContain("Forbidden (403)");
    // Still a member of the company, so the company's ordinary tools keep working.
    expect((await callTool(admin.token, "get_current_user")).result?.structuredContent?.role).toBe("member");
  });

  it("a promotion also applies on the next call, with the same token", async () => {
    const owner = await signIn("Owner Omar");
    const member = await signIn("Member Mina", { joinOrgId: owner.orgId });
    expect((await callTool(member.token, "list_company_members")).result?.isError).toBe(true);
    await setRole(member, "admin");
    expect((await callTool(member.token, "list_company_members")).result?.isError).toBeFalsy();
  });
});

describe("tenant context: tool input can't choose the company or user", () => {
  let a: SignedIn;
  let b: SignedIn;
  beforeAll(async () => {
    [a, b] = await Promise.all([signIn("Input Alpha"), signIn("Input Beta")]);
  });

  it("no tool's input schema has a company, tenant or user id", async () => {
    const res = await postMcp(a.token, "tools/list");
    const body = (await readBody(res)) as unknown as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] } };
    const tools = body.result.tools;
    expect(tools.length).toBeGreaterThan(5);
    const forbidden = /^(org|orgs|organi[sz]ation|company|tenant|user|member)(_?ids?)?$|(org|organi[sz]ation|company|tenant|user)_?ids?$/i;
    for (const tool of tools) {
      for (const property of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(property, `${tool.name}.${property}`).not.toMatch(forbidden);
      }
    }
  });

  it("an extra argument naming another company is ignored: the answer is still the caller's own company", async () => {
    const sneaky = { org_id: b.orgId, orgId: b.orgId, organizationId: b.orgId, company_id: b.orgId, user_id: b.userId, userId: b.userId };

    const me = await callTool(a.token, "get_current_user", sneaky);
    expect(me.result?.structuredContent).toMatchObject({ companyId: a.orgId, userId: a.userId });

    const members = await callTool(a.token, "list_company_members", sneaky);
    const emails = (members.result?.structuredContent?.members as { email: string }[]).map((m) => m.email);
    expect(emails).toEqual([a.email]);
    expect(emails).not.toContain(b.email);
  });
});

// Needs the Neon dev branch (.env), like the other data tests.
describe.skipIf(!env.TEST_OWNER_DATABASE_URL)("tenant context: page cursors belong to one person in one company", () => {
  const ownerUrl = env.TEST_OWNER_DATABASE_URL;
  let a: SignedIn;
  let a2: SignedIn;
  let b: SignedIn;

  beforeAll(async () => {
    [a, b] = await Promise.all([signIn("Cursor Alpha"), signIn("Cursor Beta")]);
    a2 = await signIn("Cursor Alpha colleague", { joinOrgId: a.orgId });
    await Promise.all([seedCompany(ownerUrl, a.orgId), seedCompany(ownerUrl, b.orgId)]);
  }, 90_000);

  afterAll(async () => {
    await Promise.all([a && removeCompany(ownerUrl, a.orgId), b && removeCompany(ownerUrl, b.orgId)]);
  }, 90_000);

  it("a cursor works for the person who got it, and is refused for anyone else", async () => {
    const first = await callTool(a.token, "list_orders", { limit: 2 });
    const cursor = first.result?.structuredContent?.next_cursor as string;
    expect(cursor).toBeTruthy();

    expect((await callTool(a.token, "list_orders", { limit: 2, cursor })).result?.isError).toBeFalsy();

    for (const other of [b, a2]) {
      const reused = await callTool(other.token, "list_orders", { limit: 2, cursor });
      expect(reused.result?.isError).toBe(true);
      expect(reused.result?.content?.[0]?.text).toContain("another user or company");
    }
  });
});
