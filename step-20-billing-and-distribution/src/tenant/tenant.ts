// Step 07 multi-tenancy. Tenant context resolved ONCE per request from the verified token, then passed to every
// tool/resource/prompt. orgId + userId come ONLY from the verified token; never from tool input. Membership + role
// are re-checked against the DATABASE on EVERY request (a removed member / demoted admin loses access next call).
export type OrganizationRole = "admin" | "member" | "owner" | string;

/** Isolation tier per company. shared = shared schema + RLS on shared DB; enterprise = dedicated Neon DB. */
export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  userId: string;
  orgId: string;            // verified token only; never tool input
  role: OrganizationRole;   // CURRENT role from membership table (not trusted from token)
  tier?: TenantTier;        // isolation tier
  databaseBindingName?: string; // enterprise: which Hyperdrive binding; NOT exposed to tools
  email?: string | null;
  name?: string | null;
}
export type Caller = TenantContext;
export interface MemberRecord { id: string; organizationId: string; userId: string; role: OrganizationRole; createdAt: string; }

export class AuthError extends Error { constructor(public status: number, public code: string, message: string) { super(message); this.name = "AuthError"; } }

export function isAdminRole(role: OrganizationRole): boolean {
  // Better Auth stores multiple organization roles as a trimmed comma-separated string.
  return role.split(",").map((entry) => entry.trim()).some((entry) => entry === "admin" || entry === "owner");
}

/** Re-read current membership from D1 (never trust token role); throws if not an active member. */
export async function getCurrentMember(db: D1Database, ctx: Pick<TenantContext, "userId" | "orgId">): Promise<MemberRecord> {
  const row = await db.prepare(`SELECT id, organizationId, userId, role, createdAt FROM member WHERE userId = ? AND organizationId = ? LIMIT 1`).bind(ctx.userId, ctx.orgId).first<MemberRecord>();
  if (!row) throw new AuthError(403, "FORBIDDEN", "User is not an active member of the selected organization.");
  return row;
}

// ---------------------------------------------------------- tenant-scoped names (book 18.12) ----
/** Sanitize one path segment so a part can't inject `:`/`/`/`..` across namespaces. */
function seg(s: string): string {
  const v = String(s);
  if (v.length === 0 || /[\s:\/\\*?[\]{}]/.test(v) || v === "." || v === ".." || v.startsWith(".")) throw new AuthError(400, "BAD_TENANT_KEY", "invalid key segment");
  return v;
}

/** KV key scoped to the company (and optionally user). Two companies can never share an entry. org from ctx, never input. */
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  const base = `org:${seg(ctx.orgId)}`;
  return [base, ...parts.map(seg)].join(":");
}
/** Per-company settings KV key (official: org:<orgId>:settings). */
export function tenantSettingsKey(ctx: TenantContext): string { return tenantKey(ctx, "settings"); }

/** Durable Object name scoped to company (+ optional user). Step 15 uses this; built now so later steps reuse it. */
export function tenantObjectName(ctx: TenantContext, name?: string): string {
  return name ? `org:${seg(ctx.orgId)}:user:${seg(ctx.userId)}:${seg(name)}` : `org:${seg(ctx.orgId)}:user:${seg(ctx.userId)}`;
}

/** Step 20: company-wide Durable Object name `org:<orgId>` (no user). Verified org id only; never tool input. */
export function tenantOrgObjectName(orgIdOrCtx: string | Pick<TenantContext, "orgId">): string {
  const orgId = typeof orgIdOrCtx === "string" ? orgIdOrCtx : orgIdOrCtx.orgId;
  return `org:${seg(orgId)}`;
}

// -------------------------------------------------------------- tenant envelope (book 18.12) ----
/** Carried with every queue message, Workflow run, task, event; re-checked when handled. NOT trusted from input. */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}
export function tenantEnvelope(ctx: TenantContext, requestId: string): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}
export function envelopeOrgId(env: TenantEnvelope): string { return env.orgId; }

// ------------------------------------------------------- back-compat (Step 04/06) helpers ----
export function tenantKeyPrefix(ctx: TenantContext): string { return `org:${ctx.orgId}:user:${ctx.userId}:`; }
export function tenantNotePrefix(ctx: TenantContext): string { return `${tenantKeyPrefix(ctx)}note:`; }
export function tenantNoteKey(ctx: TenantContext, noteId: string): string { return `${tenantNotePrefix(ctx)}${noteId}`; }
