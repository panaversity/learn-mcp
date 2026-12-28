import { requireScopes } from "@modelcontextprotocol/server";
import type { ScopeChallengeHandler } from "@modelcontextprotocol/server";

// Step 16: LEAST PRIVILEGE per tool. Every tool declares exactly which OAuth
// scopes it needs; a token missing a scope gets a clear 403 "insufficient
// scope" challenge (RFC 6750; MCP SDK v2 `requireScopes`). A read-only token can
// never write, create, import, update or delete.
//
// Scope checks are NOT the only guard ("defense in depth", "authority at run
// time", AGENTS.md): identity comes only from a verified token; org_id/user_id
// are NEVER tool input; membership + CURRENT role are re-checked against the
// source of truth (D1 member table) before each consequential action; the
// database enforces tenant isolation again (forTenant + Postgres RLS + per-org
// keys); destructive tools additionally require sealed elicitation confirmation
// (src/security/confirm.ts). Hiding a tool is not protecting it.

// --- scope names ------------------------------------------------------------
export const SCOPE_SALES_READ = "sales:read"; // read orders, summaries, schema, policy, products, events
export const SCOPE_ORDERS_WRITE = "orders:write"; // create_order, draft tools, submit_draft
export const SCOPE_ORDERS_IMPORT = "orders:import"; // bulk_import_orders + background import consumer
export const SCOPE_MEMBERS_READ = "members:read"; // list_company_members (admin role re-checked in DB)
export const SCOPE_COMPANY_READ = "company:read"; // list_my_companies, get_company_settings, playbook reads
export const SCOPE_COMPANY_ADMIN = "company:admin"; // update_company_settings, invite_member, remove_member, admin writes

/** Scopes the authorization server may grant (advertised by Better Auth MCP `scopes`). */
export const GRANTABLE_SCOPES = [
  SCOPE_SALES_READ,
  SCOPE_ORDERS_WRITE,
  SCOPE_ORDERS_IMPORT,
  SCOPE_MEMBERS_READ,
  SCOPE_COMPANY_READ,
  SCOPE_COMPANY_ADMIN,
] as const;

/** Which scopes each tool requires. Kept next to nothing else; reviewed in SECURITY.md. */
export const TOOL_SCOPES = {
  // sales read
  describe_schema: [SCOPE_SALES_READ],
  answer_business_question: [SCOPE_SALES_READ],
  compare_designs: [SCOPE_SALES_READ],
  list_orders: [SCOPE_SALES_READ],
  get_sales_summary: [SCOPE_SALES_READ],
  search_sales_policy: [SCOPE_SALES_READ],
  find_products: [SCOPE_SALES_READ],
  // sales write
  create_order: [SCOPE_ORDERS_WRITE],
  add_policy_document: [SCOPE_COMPANY_ADMIN],
  // durable per-user drafts
  add_to_draft: [SCOPE_ORDERS_WRITE],
  view_draft: [SCOPE_ORDERS_WRITE],
  clear_draft: [SCOPE_ORDERS_WRITE],
  submit_draft: [SCOPE_ORDERS_WRITE],
  // order import (queued background work; consumer re-checks membership+role per row)
  bulk_import_orders: [SCOPE_ORDERS_IMPORT],
  get_import_status: [SCOPE_ORDERS_IMPORT],
  // company
  list_my_companies: [SCOPE_COMPANY_READ],
  get_company_settings: [SCOPE_COMPANY_READ],
  list_company_members: [SCOPE_MEMBERS_READ],
  update_company_settings: [SCOPE_COMPANY_ADMIN],
  invite_member: [SCOPE_COMPANY_ADMIN],
  remove_member: [SCOPE_COMPANY_ADMIN],
  update_company_playbook: [SCOPE_COMPANY_ADMIN],
} as const;

export type ToolName = keyof typeof TOOL_SCOPES;

/** MCP SDK v2 scope challenge. Requests without auth are left to the authentication gate (401). */
export function scopeChallengeFor(tool: ToolName): ScopeChallengeHandler {
  const scopes: readonly string[] = TOOL_SCOPES[tool];
  if (scopes.length === 0) throw new Error(`tool ${tool} declares no scopes`); // least privilege: every tool needs >=1 scope
  return requireScopes(scopes[0], ...scopes.slice(1));
}

/** Pure check used inside handlers as defense in depth, independent of SDK wiring. */
export function hasRequiredScopes(granted: readonly string[], required: readonly string[]): boolean {
  return required.every((scope) => granted.includes(scope));
}
