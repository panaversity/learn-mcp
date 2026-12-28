import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";

// Step 16: WHO is calling, resolved ONCE per request from a VERIFIED token —
// never from tool input. No tool, resource or prompt ever accepts a company or
// user ID as an argument.
//
// Identity arrives in `ctx.http.authInfo`, which our authentication gate fills
// only after verifying issuer, audience and expiry. This server's auth shape
// puts a resolved `Caller` in `authInfo.extra.caller` ({ orgId, userId, role,
// ... }); the generic reference shape `extra.orgId` / `extra.userId` is also
// accepted. Company (orgId) and user (userId) come from the VERIFIED token,
// never by the caller, and membership + CURRENT role are re-checked against the
// source of truth before each consequential action.

export interface Actor {
  /** Company / tenant id. Data is always scoped to this. Never from tool input. */
  orgId: string;
  /** Authenticated user id. Never from tool input. */
  userId: string;
  /** Roles from the verified token + membership, re-checked against the source of truth before consequential actions. */
  roles: string[];
  /** OAuth scopes granted to this token. Least privilege per tool (src/security/scopes.ts). */
  scopes: string[];
  /** OAuth client id from the verified token. */
  clientId: string;
  /** True only when a token was verified. Unauthenticated calls are NOT trusted. */
  authenticated: boolean;
}

export const ANONYMOUS_ORG = "org:anonymous";
export const ANONYMOUS_USER = "user:anonymous";

export const ANONYMOUS_ACTOR: Actor = {
  orgId: ANONYMOUS_ORG,
  userId: ANONYMOUS_USER,
  roles: [],
  scopes: [],
  clientId: "anonymous",
  authenticated: false,
};

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function rolesFrom(extra: Record<string, unknown>, caller: Record<string, unknown>): string[] {
  const out = new Set<string>(asStringArray(extra.roles));
  for (const key of ["roles", "role"]) {
    const v = caller[key];
    if (typeof v === "string" && v) {
      // Better Auth stores multiple organization roles as a trimmed comma-separated string.
      for (const part of v.split(",")) {
        const t = part.trim();
        if (t) out.add(t);
      }
    } else {
      for (const r of asStringArray(v)) out.add(r);
    }
  }
  return [...out];
}

/** Build an Actor from verified auth info. Anything missing stays anonymous / empty. */
export function actorFromAuthInfo(authInfo: AuthInfo | undefined): Actor {
  if (authInfo === undefined) return { ...ANONYMOUS_ACTOR };
  const extra = (authInfo.extra ?? {}) as Record<string, unknown>;
  // This server (Step 07+) wraps a resolved Caller in extra.caller; reference shape is extra.orgId/userId.
  const caller = (extra.caller ?? {}) as Record<string, unknown>;
  const orgId = asString(caller.orgId ?? caller.org_id ?? extra.orgId ?? extra.org_id ?? extra.tenantId ?? extra.tenant_id ?? extra.organizationId, ANONYMOUS_ORG);
  const userId = asString(caller.userId ?? caller.user_id ?? extra.userId ?? extra.user_id ?? extra.sub, ANONYMOUS_USER);
  return {
    orgId,
    userId,
    roles: rolesFrom(extra, caller),
    scopes: asStringArray(authInfo.scopes),
    clientId: asString(authInfo.clientId, "unknown-client"),
    authenticated: true,
  };
}

/** Resolve the actor for a tool call from the request context. */
export function actorFromContext(ctx: ServerContext): Actor {
  return actorFromAuthInfo(ctx.http?.authInfo);
}

/** Stable binding string for sealing confirmations: company + user, never from tool input. Length-safe separator. */
export function actorBindingKey(actor: Actor): string {
  return `${actor.orgId} ${actor.userId}`;
}
