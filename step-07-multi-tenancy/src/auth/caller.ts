import { env } from "cloudflare:workers";
import type { AuthInfo, McpRequestContext } from "@modelcontextprotocol/server";
import { ORG_CLAIM } from "./options.js";
import { isUserEmailVerified, type TenantTier } from "../tenant/tenant.js";
import { forTenant, connectHyperdrive, type HyperdriveLike } from "../sales/db.js";

export type Role = "admin" | "member";
// Step 07 TenantContext: { orgId, userId, role, tier }. org+user from VERIFIED token only; role read from DB now;
// membership re-checked every request. No tool accepts org_id/user_id. tier + binding NOT exposed to tool code.
export interface Caller { userId: string; orgId: string; role: Role; tier: TenantTier; databaseBindingName?: string; }
export interface AccessTokenClaims { sub?: string; azp?: string; scope?: string; exp?: number; [key: string]: unknown; }

export function isAdmin(role: string): boolean { return role.split(",").map((r) => r.trim()).includes("admin") || role.split(",").map((r) => r.trim()).includes("owner"); }

export async function resolveCaller(claims: AccessTokenClaims): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];                       // verified token claim; never tool input
  if (!userId || typeof orgId !== "string" || orgId.length === 0) return null;
  // re-check membership + CURRENT role against D1 on EVERY request (removed member / demoted admin loses next call)
  const row = await env.AUTH_DB.prepare(`SELECT role FROM member WHERE userId = ? AND organizationId = ?`).bind(userId, orgId).first<{ role: string }>();
  if (!row) return null;                                 // not a member -> no access; token claim alone is insufficient
  // Step 07: UNVERIFIED email -> no protected company functionality. Verified checked against D1 every request;
  // membership + tenant isolation checks above are unchanged.
  if (!(await isUserEmailVerified(env.AUTH_DB, userId))) return null;
  const t = await resolveTenantRouting(env.HYPERDRIVE, orgId);
  return { userId, orgId, role: isAdmin(row.role) ? "admin" : "member", tier: t.tier, databaseBindingName: t.databaseBindingName };
}

/** Read company isolation tier + binding from `tenants` (RLS: own org only). Default shared/HYPERDRIVE. */
export async function resolveTenantRouting(hyperdrive: HyperdriveLike, orgId: string): Promise<{ tier: TenantTier; databaseBindingName: string }> {
  try {
    const r = await forTenant({ orgId, connect: () => connectHyperdrive(hyperdrive) }, async (db) => {
      const res = await db.query(`SELECT tier, database_binding_name FROM tenants WHERE org_id=$1`, [orgId]);
      return res.rows[0] as { tier?: string; database_binding_name?: string } | undefined;
    });
    return { tier: r?.tier === "enterprise" ? "enterprise" : "shared", databaseBindingName: r?.database_binding_name || "HYPERDRIVE" };
  } catch { return { tier: "shared", databaseBindingName: "HYPERDRIVE" }; } // no `tenants` row -> shared
}

export function toAuthInfo(token: string, claims: AccessTokenClaims, caller: Caller): AuthInfo {
  return { token, clientId: claims.azp ?? "unknown", scopes: claims.scope?.split(" ") ?? [], expiresAt: claims.exp, extra: { caller } };
}

export function callerFrom(context: McpRequestContext): Caller {
  const caller = context.authInfo?.extra?.caller as Caller | undefined;
  if (!caller) throw new Error("No authenticated caller on this request.");
  return caller;
}

/** Adapt Caller -> TenantContext shape for the tenant module. */
export function asTenantContext(caller: Caller): { userId: string; orgId: string; role: string; tier: TenantTier; databaseBindingName?: string } {
  return { userId: caller.userId, orgId: caller.orgId, role: caller.role, tier: caller.tier, databaseBindingName: caller.databaseBindingName };
}
