// Step 07 company tools. Tenant context comes ONLY from verified token; no org_id/user_id input. No tool changes
// which company a token speaks for. Admin-only writes re-check current membership + admin role on the DB every call.
// Per-company settings: Neon (RLS) + Workers KV cache under tenantKey(ctx,'settings'); cache cleared on update.
import { z } from "zod";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { AuthError, isAdminRole, getCurrentMember, tenantKey, tenantSettingsKey, type TenantContext } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import { scopeChallengeFor } from "../security/scopes.js";
import { requireConfirmation, ConfirmationInputFields, type ConfirmationDeps } from "../security/confirm-tool.js";
import { actorFromContext } from "../security/actor.js";
import { escapeForWidget, sanitizeText } from "../security/injection.js";
import { recordAudit, summarizeArgs } from "../security/audit.js";

export type TenantCtx = TenantContext & { tier?: TenantContext["tier"]; databaseBindingName?: string };

function toTenantContext(caller: TenantCtx): TenantContext {
  return { userId: caller.userId, orgId: caller.orgId, role: caller.role, tier: caller.tier ?? "shared", email: caller.email ?? null, name: caller.name ?? null, databaseBindingName: caller.databaseBindingName };
}

// --------------------------------------------------------------- schemas ----
export const ListMyCompaniesInput = z.object({}).strict();
export const CompanySchema = z.object({ organizationId: z.string(), name: z.string(), role: z.string() }).strict();
export const ListMyCompaniesOutput = z.object({ companies: z.array(CompanySchema), activeOrgId: z.string(), note: z.string() }).strict();

export const GetCompanySettingsInput = z.object({}).strict();
export const CompanySettingsSchema = z.object({ orgId: z.string(), currency: z.string(), fiscalYearStart: z.number().int().min(1).max(12), salesThreshold: z.number() }).strict();
export const GetCompanySettingsOutput = CompanySettingsSchema;

export const UpdateCompanySettingsInput = z
  .object({
    currency: z.string().length(3).optional(),
    fiscalYearStart: z.number().int().min(1).max(12).optional(),
    salesThreshold: z.number().min(0).optional(),
    ...ConfirmationInputFields,
  })
  .strict(); // admin only; NO org_id/user_id; at least one field checked at runtime

export const UpdateCompanySettingsOutput = CompanySettingsSchema;

export const InviteMemberInput = z.object({ email: z.string().email().max(320), role: z.enum(["admin", "member"]).optional().default("member") }).strict();
export const InviteMemberOutput = z.object({ invitationId: z.string(), email: z.string(), role: z.string(), status: z.string(), note: z.string() }).strict();

export const RemoveMemberInput = z.object({ memberId: z.string().min(1).max(200).describe("Member id (from list_company_members), NOT org_id/user_id"), ...ConfirmationInputFields }).strict();
export const RemoveMemberOutput = z.object({ removedMemberId: z.string(), ok: z.literal(true) }).strict();

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const ADMIN_WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const ADMIN_DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

function ok(structured: Record<string, unknown>, text: string) { return { content: [{ type: "text" as const, text }], structuredContent: structured }; }
function err(text: string) { return { content: [{ type: "text" as const, text }], isError: true as const }; }

// --------------------------------------------------------------- list_my_companies ----
async function listMyCompanies(authDb: D1Database, ctx: TenantContext) {
  const { results } = await authDb
    .prepare(`SELECT m.organizationId AS organizationId, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ? ORDER BY o.name ASC`)
    .bind(ctx.userId).all<{ organizationId: string; name: string; role: string }>();
  return results;
}

// --------------------------------------------------------------- company settings ----
interface SettingsRow { currency: string; fiscal_year_start: number; sales_threshold: number; }
const DEFAULT_SETTINGS: SettingsRow = { currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };

async function readSettings(router: TenantRouter, ctx: TenantContext): Promise<CompanySettings> {
  const row = await router.forTenant(ctx, async (db) => {
    const r = await db.query(`SELECT currency, fiscal_year_start::int AS fiscal_year_start, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id=$1`, [ctx.orgId]);
    return (r.rows[0] as SettingsRow | undefined) ?? null;
  });
  const s = row ?? DEFAULT_SETTINGS;
  return { orgId: ctx.orgId, currency: s.currency, fiscalYearStart: Number(s.fiscal_year_start), salesThreshold: Number(s.sales_threshold) };
}

export interface CompanySettings { orgId: string; currency: string; fiscalYearStart: number; salesThreshold: number; }

// --------------------------------------------------------------- membership admin ----
async function requireAdmin(authDb: D1Database, ctx: TenantContext): Promise<void> {
  // re-check CURRENT membership + admin role against D1 immediately before the admin action
  const current = await getCurrentMember(authDb, ctx);
  if (!isAdminRole(current.role)) throw new AuthError(403, "FORBIDDEN", "Admin role required.");
}

// --------------------------------------------------------------- registration ----
export function registerCompanyTools(server: McpServer, authDb: D1Database, kv: KVNamespace, router: TenantRouter, caller: TenantCtx, sec: ConfirmationDeps): void {
  const ctx = toTenantContext(caller);

  server.registerTool("list_my_companies", {
    title: "List my companies",
    description: "List the companies (organizations) the signed-in user belongs to, with current role. To work in another company, RECONNECT and pick it; no tool changes which company this token speaks for. No org/user IDs accepted.",
    inputSchema: ListMyCompaniesInput, outputSchema: ListMyCompaniesOutput, annotations: READ_ONLY, scopeChallenge: scopeChallengeFor("list_my_companies"),
  }, async () => {
    try {
      const companies = await listMyCompanies(authDb, ctx);
      return ok({ companies, activeOrgId: ctx.orgId, note: "Reconnect and select a company to switch; no tool can change your company." }, `You belong to ${companies.length} company(ies).`);
    } catch (e) { return err(e instanceof AuthError ? `${e.code}: ${e.message}` : "Could not list companies."); }
  });

  server.registerTool("get_company_settings", {
    title: "Get company settings",
    description: "Read the caller's company settings (currency, fiscal year start, sales threshold). Cached in KV under org:<orgId>:settings. No org/user IDs accepted.",
    inputSchema: GetCompanySettingsInput, outputSchema: GetCompanySettingsOutput, annotations: READ_ONLY, scopeChallenge: scopeChallengeFor("get_company_settings"),
  }, async () => {
    try {
      const cacheKey = tenantSettingsKey(ctx);
      const cached = await kv.get(cacheKey, "json").catch(() => null);
      if (cached) return ok(cached as unknown as Record<string, unknown>, "Company settings (cached).");
      const settings = await readSettings(router, ctx);
      await kv.put(cacheKey, JSON.stringify(settings)).catch(() => {});
      return ok(settings as unknown as Record<string, unknown>, "Company settings.");
    } catch { return err("Could not read company settings."); }
  });

  server.registerTool("update_company_settings", {
    title: "Update company settings",
    description: "ADMIN ONLY. Update caller's company settings (currency, fiscalYearStart, salesThreshold). Stored in Neon with RLS; clears KV cache. No org/user IDs accepted; members get a 403-style error.",
    inputSchema: UpdateCompanySettingsInput, outputSchema: UpdateCompanySettingsOutput, annotations: { ...ADMIN_WRITE, destructiveHint: true }, scopeChallenge: scopeChallengeFor("update_company_settings"),
  }, async (args, callCtx: ServerContext) => {
    try {
      // Re-check CURRENT membership + admin role against D1 immediately before this consequential action.
      await requireAdmin(authDb, ctx);
      const { currency, fiscalYearStart, salesThreshold } = args;
      if (currency === undefined && fiscalYearStart === undefined && salesThreshold === undefined) return err("provide at least one setting to update");
      const bindingArgs = { currency: currency ?? null, fiscalYearStart: fiscalYearStart ?? null, salesThreshold: salesThreshold ?? null };
      // DESTRUCTIVE/OVERWRITE: sealed confirmation (input_required + form-mode elicitation; two-call fallback). Nothing happens before this passes.
      const gate = await requireConfirmation({
        server, ctx: callCtx, codec: sec.codec, actor: actorFromContext(callCtx), tool: "update_company_settings",
        bindingArgs, requiredPhrase: `update settings ${bindingArgs.currency ?? ""} ${bindingArgs.fiscalYearStart ?? ""} ${bindingArgs.salesThreshold ?? ""}`.trim(),
        message: `Overwrite company settings${currency ? ` currency=${sanitizeText(currency)}` : ""}${fiscalYearStart !== undefined ? ` fiscalYearStart=${fiscalYearStart}` : ""}${salesThreshold !== undefined ? ` salesThreshold=${salesThreshold}` : ""}? This overwrites current values.`,
        fallbackState: args.confirmation, fallbackPhrase: args.confirm, nonceStore: sec.nonceStore ?? null,
      });
      if (!gate.proceed) return gate.result;
      // Re-check admin again right before writing (authority at run time).
      await requireAdmin(authDb, ctx);
      await router.forTenant(ctx, async (db) => {
        await db.query(
          `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
           VALUES ($1, COALESCE($2,'USD'), COALESCE($3,1), COALESCE($4,0), now())
           ON CONFLICT (org_id) DO UPDATE SET
             currency = COALESCE(EXCLUDED.currency, company_settings.currency),
             fiscal_year_start = COALESCE($3, company_settings.fiscal_year_start),
             sales_threshold = COALESCE($4, company_settings.sales_threshold),
             updated_at = now()
           WHERE company_settings.org_id = $1`,
          [ctx.orgId, currency ?? null, fiscalYearStart ?? null, salesThreshold ?? null],
        );
      });
      const cacheKey = tenantSettingsKey(ctx);
      await kv.delete(cacheKey).catch(() => {}); // clear cache on update
      const settings = await readSettings(router, ctx);
      return ok(settings as unknown as Record<string, unknown>, "Company settings updated.");
    } catch (e) {
      if (e instanceof AuthError) return err(`${e.code}: ${e.message}`); // 403-style for members
      return err("Could not update company settings.");
    }
  });

  server.registerTool("invite_member", {
    title: "Invite member",
    description:
      "ADMIN ONLY. Invite an email to the caller's company (role admin|member). Creates a pending invitation; the invitee ACCEPTS ON A SIGNED-IN PAGE whose verified email matches the invitation. The server sends NO email. " +
      "No org/user IDs accepted; members get a 403-style error.",
    inputSchema: InviteMemberInput, outputSchema: InviteMemberOutput, annotations: ADMIN_WRITE, scopeChallenge: scopeChallengeFor("invite_member"),
  }, async (args) => {
    try {
      await requireAdmin(authDb, ctx);
      const invitationId = `inv_${crypto.randomUUID()}`;
      const now = new Date(); const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
      await authDb.prepare(`INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId, createdAt) VALUES (?,?,?,?,?,?,?,?)`)
        .bind(invitationId, ctx.orgId, args.email.toLowerCase(), args.role, "pending", expiresAt, ctx.userId, now.toISOString()).run();
      return ok({ invitationId, email: args.email, role: args.role, status: "pending", note: "Invitee must accept on a signed-in page with a verified email matching this invitation. No email is sent." }, `Invitation created for ${args.email}.`);
    } catch (e) { if (e instanceof AuthError) return err(`${e.code}: ${e.message}`); return err("Could not create invitation."); }
  });

  server.registerTool("remove_member", {
    title: "Remove member",
    description:
      "ADMIN ONLY. Remove a member from the caller's company. A removed member loses access on their NEXT call (membership is re-checked against the DB every request). No org/user IDs accepted (member id only); members get a 403-style error.",
    inputSchema: RemoveMemberInput, outputSchema: RemoveMemberOutput, annotations: ADMIN_DESTRUCTIVE, scopeChallenge: scopeChallengeFor("remove_member"),
  }, async (args, callCtx: ServerContext) => {
    try {
      // Re-check CURRENT membership + admin role against D1 immediately before this consequential action.
      await requireAdmin(authDb, ctx);
      const memberId = args.memberId;
      // DESTRUCTIVE: removing a member revokes access. Sealed confirmation required; nothing happens before this passes.
      const gate = await requireConfirmation({
        server, ctx: callCtx, codec: sec.codec, actor: actorFromContext(callCtx), tool: "remove_member",
        bindingArgs: { memberId }, requiredPhrase: `remove member ${memberId}`,
        message: `Remove member ${escapeForWidget(memberId)} from your company? They lose access on their next call. Type exactly: remove member ${sanitizeText(memberId)}`,
        fallbackState: args.confirmation, fallbackPhrase: args.confirm, nonceStore: sec.nonceStore ?? null,
      });
      if (!gate.proceed) return gate.result;
      // Re-check admin again right before the deletion (authority at run time).
      await requireAdmin(authDb, ctx);
      // can't remove from another org; scoped to caller's org
      await authDb.prepare(`DELETE FROM member WHERE id = ? AND organizationId = ?`).bind(memberId, ctx.orgId).run();
      await audit(sec, callCtx, "remove_member", "ok", { memberId });
      return ok({ removedMemberId: memberId, ok: true }, `Removed member ${memberId}.`);
    } catch (e) { if (e instanceof AuthError) return err(`${e.code}: ${e.message}`); return err("Could not remove member."); }
  });
}

// --- audit helper ----------------------------------------------------------
async function audit(sec: ConfirmationDeps, callCtx: ServerContext, tool: string, result: "ok" | "error" | "denied", args: unknown, reason?: string): Promise<void> {
  try {
    const actor = actorFromContext(callCtx);
    await recordAudit(sec.audit ?? { write: async () => {} }, {
      orgId: actor.orgId, userId: actor.userId, authenticated: actor.authenticated, actorKind: "user", clientId: actor.clientId,
      tool, argsSummary: summarizeArgs(args), result, ...(reason !== undefined ? { reason } : {}),
    });
  } catch { /* audit never breaks request */ }
}
