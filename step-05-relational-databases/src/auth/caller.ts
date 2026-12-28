import { env } from "cloudflare:workers";
import type { AuthInfo, McpRequestContext } from "@modelcontextprotocol/server";
import { ORG_CLAIM } from "./options.js";

export type Role = "admin" | "member";
export interface Caller { userId: string; orgId: string; role: Role; }
export interface AccessTokenClaims { sub?: string; azp?: string; scope?: string; exp?: number; [key: string]: unknown; }

export function isAdmin(role: string): boolean { return role.split(",").map((r) => r.trim()).includes("admin") || role.split(",").map((r) => r.trim()).includes("owner"); }

export async function resolveCaller(claims: AccessTokenClaims): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (!userId || typeof orgId !== "string" || orgId.length === 0) return null;
  const row = await env.AUTH_DB.prepare(`SELECT role FROM member WHERE userId = ? AND organizationId = ?`).bind(userId, orgId).first<{ role: string }>();
  if (!row) return null;
  return { userId, orgId, role: isAdmin(row.role) ? "admin" : "member" };
}

export function toAuthInfo(token: string, claims: AccessTokenClaims, caller: Caller): AuthInfo {
  return { token, clientId: claims.azp ?? "unknown", scopes: claims.scope?.split(" ") ?? [], expiresAt: claims.exp, extra: { caller } };
}

export function callerFrom(context: McpRequestContext): Caller {
  const caller = context.authInfo?.extra?.caller as Caller | undefined;
  if (!caller) throw new Error("No authenticated caller on this request.");
  return caller;
}
