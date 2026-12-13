import { describe, expect, it } from "vitest";
import { isAdminRole, tenantNoteKey, type OrganizationRole, type TenantContext } from "../src/tenant/tenant.js";
import { listCompanyMembers } from "../src/tools/list-company-members.js";

const now = "2026-12-03T00:00:00.000Z";

interface MemberRow {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  createdAt: string;
  name: string | null;
  email: string | null;
}

function memberDb(currentRole: string, members: MemberRow[], calls: Array<{ sql: string; args: unknown[] }> = []): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          calls.push({ sql, args });
          return {
            async first<T>(): Promise<T | null> {
              return {
                id: "member-current",
                organizationId: "org-a",
                userId: "admin",
                role: currentRole,
                createdAt: now,
              } as T;
            },
            async all<T>(): Promise<{ results: T[] }> {
              return { results: members as unknown as T[] };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

const ctx: TenantContext = { userId: "admin", orgId: "org-a", role: "member" };

describe("organization admin role verification", () => {
  it.each([
    "admin",
    "owner",
    "member,admin",
    "member, admin",
    "owner,member",
    "member, owner",
    " admin ",
  ] satisfies OrganizationRole[])("accepts admin authority in %s", (role) => {
    expect(isAdminRole(role)).toBe(true);
  });

  it.each(["member", "notadmin", "administrator", "", " member "])("rejects non-admin role %s", (role) => {
    expect(isAdminRole(role)).toBe(false);
  });

  it("list_company_members re-checks current D1 role instead of trusting ctx.role", async () => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const members: MemberRow[] = [
      { id: "m1", organizationId: "org-a", userId: "admin", role: "member,admin", createdAt: now, name: "Admin", email: "a@example.com" },
      { id: "m2", organizationId: "org-a", userId: "member", role: "member", createdAt: now, name: null, email: null },
    ];
    const result = await listCompanyMembers(memberDb("member, admin", members, calls), ctx);

    expect(result.map((member) => member.userId)).toEqual(["admin", "member"]);
    expect(result.map((member) => member.organizationId)).toEqual(["org-a", "org-a"]);
    const listCall = calls.find((call) => call.sql.includes("JOIN user"));
    expect(listCall?.args).toEqual(["org-a"]);
  });

  it("list_company_members rejects a token admin when current D1 membership is member-only", async () => {
    await expect(listCompanyMembers(memberDb("member", []), { ...ctx, role: "admin" })).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("list_company_members rejects non-members", async () => {
    const nonMemberDb = {
      prepare() {
        return { bind() { return { async first<T>(): Promise<T | null> { return null; } }; } };
      },
    } as unknown as D1Database;

    await expect(listCompanyMembers(nonMemberDb, ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });
});

describe("tenant-scoped KV keys", () => {
  it("keeps keys under org + verified user + note prefix", () => {
    const noteId = "18793f48-fcf2-4c57-ac81-5f99b3991535";
    expect(tenantNoteKey(ctx, noteId)).toBe(`org:org-a:user:admin:note:${noteId}`);
  });
});
