import { describe, expect, it } from "vitest";
import { recheckPublishAuthority, type PublishAuthorityEnv } from "../src/workflows/publish-authority.js";

// Authority at run time (step-13 checklist): a user DEMOTED or REMOVED between approval
// and publish must not publish. recheckPublishAuthority re-reads CURRENT D1 membership;
// it never trusts the approval event or the role captured at run start.

interface MemberRow { id: string; organizationId: string; userId: string; role: string; createdAt: string }

function dbWithMembers(members: MemberRow[]): D1Database {
  return {
    prepare(_sql: string) {
      return {
        bind(userId: string, orgId: string) {
          return {
            async first<T>(): Promise<T | null> {
              const m = members.find((x) => x.userId === userId && x.organizationId === orgId);
              return (m ?? null) as T | null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

function member(userId: string, role: string, orgId = "org-a"): MemberRow {
  return { id: `m-${userId}`, organizationId: orgId, userId, role, createdAt: "2026-12-05T00:00:00.000Z" };
}

function env(members: MemberRow[]): PublishAuthorityEnv {
  return { AUTH_DB: dbWithMembers(members) } as unknown as PublishAuthorityEnv;
}

const ORG = "org-a";
const STARTER = "starter";
const APPROVER = "approver";

describe("recheckPublishAuthority (demotion/removal between approval and publish)", () => {
  it("ok when starter is active member and approver is still admin", async () => {
    const r = await recheckPublishAuthority(
      env([member(STARTER, "member"), member(APPROVER, "owner")]),
      { orgId: ORG, starterUserId: STARTER, approverUserId: APPROVER },
    );
    expect(r).toEqual({ ok: true });
  });

  it("REFUSES when approver was admin at approval but is DEMOTED to member before publish", async () => {
    // At approval time approver was admin; D1 now says role=member. We re-read D1 NOW.
    const r = await recheckPublishAuthority(
      env([member(STARTER, "member"), member(APPROVER, "member")]),
      { orgId: ORG, starterUserId: STARTER, approverUserId: APPROVER },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/no longer an admin/i);
  });

  it("REFUSES when approver is REMOVED from the company before publish", async () => {
    const r = await recheckPublishAuthority(
      env([member(STARTER, "member")]),
      { orgId: ORG, starterUserId: STARTER, approverUserId: APPROVER },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/no longer an active member/i);
  });

  it("REFUSES when the run starter is removed before publish", async () => {
    const r = await recheckPublishAuthority(
      env([member(APPROVER, "admin")]),
      { orgId: ORG, starterUserId: STARTER, approverUserId: APPROVER },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/starter/i);
  });

  it("REFUSES cross-company: approver admin in ANOTHER company is not admin here", async () => {
    const r = await recheckPublishAuthority(
      env([member(STARTER, "member"), member(APPROVER, "admin", "org-b")]),
      { orgId: ORG, starterUserId: STARTER, approverUserId: APPROVER },
    );
    expect(r.ok).toBe(false);
  });

  it("REFUSES when the approval payload names no approver", async () => {
    const r = await recheckPublishAuthority(
      env([member(STARTER, "member"), member(APPROVER, "admin")]),
      { orgId: ORG, starterUserId: STARTER, approverUserId: "" },
    );
    expect(r.ok).toBe(false);
  });
});
