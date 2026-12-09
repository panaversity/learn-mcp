import type { AuthInfo } from "@modelcontextprotocol/server";

/** The two roles this server knows about. Anything else is treated as the weaker one. */
export type Role = "admin" | "member";

/**
 * Who is calling, resolved once per request before any tool runs.
 *   - userId: the token's `sub`, verified by its signature.
 *   - orgId:  the company chosen when the app connected, from the token's `org_id`.
 *   - role:   read from the `member` table on THIS request, never from the token,
 *             so removing or demoting someone takes effect on their next call.
 * No tool, resource or prompt ever takes a user or company ID as input.
 */
export type Caller = {
  userId: string;
  orgId: string;
  orgName: string;
  role: Role;
};

/** Looks up the caller's current membership. Returns null if they are no longer in the company. */
export async function loadCaller(db: D1Database, userId: string, orgId: string): Promise<Caller | null> {
  const row = await db
    .prepare(
      `select m."role" as role, o."name" as orgName
         from "member" m join "organization" o on o."id" = m."organizationId"
        where m."organizationId" = ? and m."userId" = ?`,
    )
    .bind(orgId, userId)
    .first<{ role: string; orgName: string }>();
  if (!row) return null;
  return { userId, orgId, orgName: row.orgName, role: toRole(row.role) };
}

/**
 * Better Auth stores roles as a comma-separated list (e.g. "admin" or "admin,member").
 * Only an explicit "admin" grants admin rights; anything unexpected gets the
 * least privilege ("member").
 */
function toRole(stored: string): Role {
  return stored.split(",").map((r) => r.trim()).includes("admin") ? "admin" : "member";
}

/**
 * The MCP SDK carries verified auth through a request as `AuthInfo`. We put
 * our Caller in its `extra` field, and read it back with this helper.
 */
export function callerFromAuthInfo(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  // Only reachable if a request skipped the token check in index.ts, which must never happen.
  if (!caller) throw new Error("No verified caller on this request.");
  return caller;
}
