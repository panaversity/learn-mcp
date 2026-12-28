// Authority at run time for the sales-report Workflow.
// Extracted as a pure module (no `cloudflare:workers` import) so it can be unit-tested
// in the plain Node test pool as well as inside the Worker. Fails closed.

import { getCurrentMember, isAdminRole } from "../tenant/tenant.js";

/** Current membership from D1, or null. Never trusts a cached role; re-reads the `member` table. */
export interface MemberInfo { organizationId: string; userId: string; role: string; }

export interface PublishAuthorityEnv { AUTH_DB: D1Database; [key: string]: unknown; }

/** Current membership from D1, or null. Never trusts a cached role; re-reads the `member` table. */
export async function safeGetMember(env: PublishAuthorityEnv, ctx: { userId: string; orgId: string }): Promise<MemberInfo | null> {
  try {
    const m = await getCurrentMember(env.AUTH_DB, ctx);
    if (m.organizationId !== ctx.orgId || m.userId !== ctx.userId) return null; // identity mismatch: fail closed
    return { organizationId: m.organizationId, userId: m.userId, role: m.role };
  } catch {
    return null; // removed member / unknown user -> no rights
  }
}

/**
 * Authority at run time: re-read CURRENT membership + role in D1 right before publishing.
 * Never trusts the approval event or the role captured at run start. Fails closed.
 * Returns { ok: true } only if BOTH the run starter is still an active member AND the
 * approver is still an active ADMIN. A user demoted or removed between approval and
 * publish returns { ok: false, reason } and nothing is published.
 */
export async function recheckPublishAuthority(
  env: PublishAuthorityEnv,
  ctx: { orgId: string; starterUserId: string; approverUserId: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const starter = await safeGetMember(env, { userId: ctx.starterUserId, orgId: ctx.orgId });
  if (!starter) return { ok: false, reason: "Run starter is no longer an active member of the company." };
  const approver = await safeGetMember(env, { userId: ctx.approverUserId, orgId: ctx.orgId });
  if (!approver) return { ok: false, reason: "Approver is no longer an active member of the company." };
  if (!isAdminRole(approver.role)) return { ok: false, reason: "Approver is no longer an admin of the company." };
  return { ok: true };
}
