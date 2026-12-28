import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { resolveCaller } from "../src/auth/caller.js";
import { listCompanyMembers } from "../src/tools/list-company-members.js";

const now = new Date().toISOString();
async function seed(orgId: string, userId: string, role: string) {
  await env.AUTH_DB.prepare(`INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)`).bind(userId, userId, `${userId}@example.com`, 1, now, now).run();
  await env.AUTH_DB.prepare(`INSERT OR IGNORE INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)`).bind(orgId, orgId, orgId, now).run();
  await env.AUTH_DB.prepare(`INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)`).bind(`m-${orgId}-${userId}`, orgId, userId, role, now).run();
}
beforeEach(async () => { await env.AUTH_DB.batch([`DELETE FROM member`, `DELETE FROM organization`, `DELETE FROM user`].map((q) => env.AUTH_DB.prepare(q))); });

describe("Better Auth D1 + organization + roles", () => {
  it("org_id + sub, no token role; membership/role re-read every request", async () => {
    await seed("org-a", "user-a", "admin");
    let c = await resolveCaller({ sub: "user-a", org_id: "org-a", role: "member" });
    expect(c).toMatchObject({ userId: "user-a", orgId: "org-a", role: "admin", tier: "shared" });
    await env.AUTH_DB.prepare(`UPDATE member SET role='member' WHERE organizationId='org-a' AND userId='user-a'`).run();
    c = await resolveCaller({ sub: "user-a", org_id: "org-a", role: "admin" });
    expect(c?.role).toBe("member");
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE organizationId='org-a' AND userId='user-a'`).run();
    expect(await resolveCaller({ sub: "user-a", org_id: "org-a", role: "admin" })).toBeNull();
    expect(await resolveCaller({ sub: "user-a", role: "admin" })).toBeNull();
  });
  it("no organization/user injection; admin-only list_company_members re-checks D1", async () => {
    await seed("org-a", "admin", "admin"); await seed("org-a", "member", "member"); await seed("org-b", "other", "admin");
    const members = await listCompanyMembers(env.AUTH_DB, { userId: "admin", orgId: "org-a", role: "admin" });
    expect(members.map((m) => m.userId).sort()).toEqual(["admin", "member"]);
    await expect(listCompanyMembers(env.AUTH_DB, { userId: "member", orgId: "org-a", role: "admin" })).rejects.toMatchObject({ status: 403 });
    await expect(listCompanyMembers(env.AUTH_DB, { userId: "other", orgId: "org-b", role: "admin" })).resolves.toMatchObject({ length: 1 });
  });
  it("rejects /mcp without bearer token with 401 + discovery", async () => {
    const res = await SELF.fetch("http://example.com/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    expect(res.status).toBe(401); expect(res.headers.get("www-authenticate")).toBeTruthy();
  });
});
