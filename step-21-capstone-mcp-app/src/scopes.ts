import type { JWTPayload } from "jose";
import { requireScopes, type AuthInfo } from "@modelcontextprotocol/server";

/**
 * OAuth scopes this server advertises. A scope says what a connected client
 * may ask for; the company and the person's role in the database still decide
 * what the signed-in user may actually do.
 */
export const INVENTORY_READ = "inventory:read";
export const INVENTORY_WRITE = "inventory:write";
export const RESOURCE_SCOPES = [INVENTORY_READ, INVENTORY_WRITE] as const;

/**
 * Per-tool scope challenges, passed to the SDK as `scopeChallenge` on a tool
 * registration. The SDK answers a call to a tool whose required scopes are
 * missing with HTTP 403 and an `insufficient_scope` challenge naming them,
 * before the tool handler runs.
 */
export const readScope = requireScopes(INVENTORY_READ);
export const writeScope = requireScopes(INVENTORY_WRITE);

/** The scopes granted to this request's token (the OAuth `scope` claim). */
export function grantedScopes(claims: JWTPayload): ReadonlySet<string> {
  const raw = typeof claims.scope === "string" ? claims.scope : "";
  return new Set(raw.split(/\s+/).filter(Boolean));
}

/**
 * Build the SDK's AuthInfo from claims that requireMcpAuth has already
 * verified. The SDK uses it only to answer per-tool scope challenges; it never
 * verifies the token itself.
 */
export function toAuthInfo(request: Request, claims: JWTPayload, resource: string): AuthInfo {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const clientId =
    typeof claims.azp === "string" ? claims.azp
    : typeof claims.client_id === "string" ? claims.client_id
    : "unknown";
  return {
    token,
    clientId,
    scopes: [...grantedScopes(claims)],
    ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
    resource: new URL(resource)
  };
}
