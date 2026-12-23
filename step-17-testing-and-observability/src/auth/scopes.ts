import { ProtocolError, requireScopes, type AuthInfo, type CallToolResult } from "@modelcontextprotocol/server";

/**
 * Step 16 (SECURITY.md R5): OAuth scopes, the "what may THIS CONNECTION do"
 * half of every permission check. The other half, "what may THIS PERSON do",
 * is the role, read from the database on every request (tenant/context.ts).
 * A call goes ahead only when both allow it:
 *
 *   scope (from the token)        role (from D1, this request)
 *   stockroom:read   reads        member or admin
 *   stockroom:write  changes data member or admin
 *   stockroom:admin  admin tools  admin only (adminOnly() still checks)
 *
 * Why both: the role says what the person may do anywhere; the scope says
 * what they agreed to let this one app (Claude, ChatGPT, or a stolen token)
 * do for them. A token granted only read can't write, even for an admin.
 */
export const SCOPE = {
  read: "stockroom:read",
  write: "stockroom:write",
  admin: "stockroom:admin",
} as const;
export type StockroomScope = (typeof SCOPE)[keyof typeof SCOPE];
export const STOCKROOM_SCOPES: StockroomScope[] = [SCOPE.read, SCOPE.write, SCOPE.admin];

/**
 * What a client asks for when it first connects (the `scope` in our 401
 * challenge): all three scopes, plus a refresh token.
 *
 * We first asked for read and write only, so that an admin tool would answer
 * 403 insufficient_scope and the client would ask the user for
 * stockroom:admin then (step-up, MCP 2026-07-28 authorization). ChatGPT
 * doesn't do that yet (tested 4 December 2026): it calls the connection
 * expired and its reconnect fails, so admins could never use admin tools.
 * So admin is asked for up front. The role still decides: a member's token
 * with stockroom:admin is refused by adminOnly() (SECURITY.md R5). A client
 * may still ask for less (read only, say), and then the per-tool checks and
 * the 403 step-up challenge apply exactly as before.
 */
export const CONNECT_SCOPES = ["offline_access", SCOPE.read, SCOPE.write, SCOPE.admin];

/**
 * For a tool's config: `scopeChallenge: needs(SCOPE.write)`. MCP SDK v2's
 * requireScopes runs BEFORE the tool, at the HTTP layer, and answers a token
 * without the scope with HTTP 403 and
 *   WWW-Authenticate: Bearer error="insufficient_scope", scope="stockroom:write", resource_metadata="..."
 * so the client can ask the user for more. It checks only that the token's
 * scopes include the ones named, exactly; it knows nothing about roles,
 * companies or the database.
 */
export const needs = (scope: StockroomScope) => requireScopes(scope);

/** The verified token's scopes, from the request context the SDK gives every handler. */
export function scopesOf(ctx: unknown): readonly string[] {
  const authInfo = (ctx as { http?: { authInfo?: AuthInfo } } | undefined)?.http?.authInfo;
  return authInfo?.scopes ?? [];
}

/**
 * JSON-RPC has no standard "forbidden" code, so a refusal of a signed-in
 * caller uses this one from the implementation-defined server-error range,
 * with "403" in the message.
 */
export const FORBIDDEN = -32003;

/**
 * For the extension methods (tasks/update, tasks/cancel, events/subscribe):
 * requireScopes only covers tools, resources and prompts, so these handlers
 * check the scope themselves and throw a JSON-RPC error naming it.
 */
export function assertScope(ctx: unknown, scope: StockroomScope, method: string): void {
  if (scopesOf(ctx).includes(scope)) return;
  throw new ProtocolError(FORBIDDEN, `Forbidden (403, insufficient_scope): ${method} needs the "${scope}" permission, and this app's connection wasn't granted it. Reconnect the app and allow it.`, {
    error: "insufficient_scope",
    scope,
  });
}

/**
 * The second guard, inside the handler: the same scope check, for every path
 * that reaches a tool (requireScopes covers the 2026-07-28 HTTP path; this also
 * covers anything else, such as an older-protocol request). Returns the tool
 * error to send back, or null if the scope is there.
 */
export function missingScope(ctx: unknown, scope: StockroomScope, toolName: string): CallToolResult | null {
  if (scopesOf(ctx).includes(scope)) return null;
  return {
    isError: true,
    content: [{
      type: "text",
      text: `Forbidden (403, insufficient_scope): ${toolName} needs the "${scope}" permission, and this app's connection wasn't granted it. Nothing was changed. Ask the user to reconnect the app and allow it; don't retry this call until then.`,
    }],
  };
}
