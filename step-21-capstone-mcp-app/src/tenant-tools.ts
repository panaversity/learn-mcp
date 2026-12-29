import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getAuthContext, type AuthAdapter } from "./auth-adapter";
import { resource } from "./auth";
import { readScope, writeScope } from "./scopes";
import { confirmDestructiveAction, type ConfirmationCodec } from "./confirmations";
import {
  companySettingsInputSchema,
  companySettingsSchema,
  getCompanySettings,
  safeSettingsErrorSummary,
  updateCompanySettings,
  type SettingsKv
} from "./company-settings";
import type { TenantRole, ToolTenantContext } from "./tenant";
import { checkWriteLimit } from "./user-state";

type UserRecord = { id: string; email: string; name: string };
type MemberRecord = { id: string; organizationId: string; userId: string; role: string };
type InvitationRecord = {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: string;
  expiresAt: unknown;
};

const roleSchema = z.enum(["staff", "manager", "owner"]);
const emailSchema = z.email().trim().toLowerCase().max(254).describe("Email address of the person to invite or remove.");
const inviteInputSchema = z.object({
  email: emailSchema,
  role: roleSchema.default("staff").describe("Company role to grant; owners manage members, plans and sign-in.")
}).strict();
const removeInputSchema = z.object({
  email: emailSchema,
  confirmationToken: z.string().max(4096).optional().describe("Only for clients without elicitation: the token returned by the first call, sent back unchanged to confirm.")
}).strict();

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function forbid(tool: string, roles: readonly TenantRole[]) {
  return `403 Forbidden: ${tool} requires the ${roles.join(" or ")} role.`;
}

const MANAGER_ROLES = ["manager", "owner"] as const;

function normalizeRole(value: unknown): TenantRole {
  return value === "staff" || value === "manager" || value === "owner" ? value : "staff";
}

function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") return new Date(value).getTime();
  return Number.NaN;
}

function acceptUrl(invitationId: string): string {
  const url = new URL("/accept-invitation", new URL(resource).origin);
  url.searchParams.set("invitationId", invitationId);
  return url.href;
}

async function findUserByEmail(adapter: AuthAdapter, email: string): Promise<UserRecord | null> {
  return adapter.findOne<UserRecord>({ model: "user", where: [{ field: "email", value: email }] });
}

async function findMemberByEmail(
  adapter: AuthAdapter,
  tenant: ToolTenantContext,
  email: string
): Promise<{ user: UserRecord; member: MemberRecord } | null> {
  const user = await findUserByEmail(adapter, email);
  if (!user) return null;
  const member = await adapter.findOne<MemberRecord>({
    model: "member",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "userId", value: user.id }
    ]
  });
  return member ? { user, member } : null;
}

async function hasPendingInvitation(adapter: AuthAdapter, tenant: ToolTenantContext, email: string): Promise<boolean> {
  const invitations = await adapter.findMany<InvitationRecord>({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" }
    ]
  });
  const now = Date.now();
  return invitations.some((invitation) => {
    const expiresAt = toEpochMs(invitation.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt > now;
  });
}

export function registerTenantTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  authDb: D1Database,
  settingsKv: SettingsKv,
  userState: DurableObjectNamespace,
  confirmations: ConfirmationCodec
): void {
  server.registerTool("list_my_companies", {
    title: "List my companies",
    description: "List the companies the signed-in user belongs to and identify the company this connection uses. To work in another company, disconnect and connect again, then choose that company in the consent screen. This tool never switches the current company.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in user"),
      currentCompany: z.string().nullable(),
      companies: z.array(z.object({ name: z.string(), role: roleSchema, current: z.boolean() })),
      hint: z.string()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope
  }, async () => {
    try {
      const result = await authDb.prepare(
        `SELECT organization.id AS id, organization.name AS name, member.role AS role
         FROM member INNER JOIN organization ON organization.id = member.organizationId
         WHERE member.userId = ? ORDER BY organization.name`
      ).bind(tenant.userId).all<{ id: string; name: string; role: string }>();
      const rows = result.results ?? [];
      const companies = rows.map((row) => ({
        name: row.name,
        role: normalizeRole(row.role),
        current: row.id === tenant.orgId
      }));
      const current = companies.find((company) => company.current)?.name ?? null;
      const structured = {
        scope: "verified signed-in user" as const,
        currentCompany: current,
        companies,
        hint: "To work in another company, disconnect this connection and connect again, then select that company in the consent screen."
      };
      return {
        content: [{ type: "text", text: current ? `Current company: ${current}. ${structured.hint}` : structured.hint }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("list_my_companies failed:", error instanceof Error ? error.name : "UnknownError");
      return toolError("Could not list your companies right now. Try again shortly.");
    }
  });

  server.registerTool("get_my_permissions", {
    title: "Get my permissions",
    description: "Show the signed-in user's role in the current company and what that role may do. Company and role come from the verified token and are re-checked against the database on every request.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      role: roleSchema,
      canApprovePurchaseOrders: z.boolean(),
      canManageMembers: z.boolean(),
      canUpdateSettings: z.boolean()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope
  }, async () => ({
    content: [{ type: "text", text: `Your role in this company is ${tenant.role}.` }],
    structuredContent: {
      scope: "verified signed-in company" as const,
      role: tenant.role,
      canApprovePurchaseOrders: MANAGER_ROLES.includes(tenant.role as "manager" | "owner"),
      canManageMembers: tenant.role === "owner",
      canUpdateSettings: MANAGER_ROLES.includes(tenant.role as "manager" | "owner")
    }
  }));

  server.registerTool("get_company_settings", {
    title: "Get company settings",
    description: "Read the signed-in company's PO approval threshold, time zone and low-stock policy. Values are scoped to the company from the verified token and cached privately for that company only.",
    inputSchema: z.object({}).strict(),
    outputSchema: companySettingsSchema,
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope
  }, async () => {
    try {
      const settings = await getCompanySettings(tenant, databaseUrl, settingsKv);
      const text = settings.configured
        ? `Company settings: PO approval threshold ${settings.approvalThreshold}, time zone ${settings.timezone}, low-stock policy ${settings.lowStockPolicy}.`
        : `Company settings are not configured yet. Defaults: PO approval threshold ${settings.approvalThreshold}, time zone ${settings.timezone}, low-stock policy ${settings.lowStockPolicy}.`;
      return { content: [{ type: "text", text }], structuredContent: settings };
    } catch (error) {
      console.error("get_company_settings failed:", safeSettingsErrorSummary(error));
      return toolError("Could not read this company's settings right now. Try again shortly.");
    }
  });

  server.registerTool("update_company_settings", {
    title: "Update company settings",
    description: "Manager or owner only. Set the signed-in company's PO approval threshold, time zone and low-stock policy. This changes settings for the current company only; company identity never comes from tool input.",
    inputSchema: companySettingsInputSchema,
    outputSchema: companySettingsSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    scopeChallenge: writeScope
  }, async (input) => {
    if (!MANAGER_ROLES.includes(tenant.role as "manager" | "owner")) {
      return toolError(forbid("update_company_settings", MANAGER_ROLES));
    }
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const settings = await updateCompanySettings(tenant, databaseUrl, settingsKv, input);
      return {
        content: [{ type: "text", text: `Updated company settings: PO approval threshold ${settings.approvalThreshold}, time zone ${settings.timezone}, low-stock policy ${settings.lowStockPolicy}.` }],
        structuredContent: settings
      };
    } catch (error) {
      console.error("update_company_settings failed:", safeSettingsErrorSummary(error));
      return toolError("Could not update this company's settings right now. No settings were saved.");
    }
  });

  server.registerTool("invite_member", {
    title: "Invite a company member",
    description: "Owner only. Invite a person by email to the signed-in company with the staff, manager or owner role. This server does not send email: return the accept link to the owner, who shares it out of band. The invitee opens the link, signs in or creates an account with that exact email address, and clicks Accept invitation.",
    inputSchema: inviteInputSchema,
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      email: z.string(),
      role: roleSchema,
      invitationId: z.string(),
      acceptUrl: z.string().url(),
      note: z.string()
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ email, role }) => {
    if (tenant.role !== "owner") return toolError(forbid("invite_member", ["owner"]));
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const { adapter, generateId } = await getAuthContext();
      const existing = await findMemberByEmail(adapter, tenant, email);
      if (existing) {
        return toolError("That person is already a member of this company.");
      }
      if (await hasPendingInvitation(adapter, tenant, email)) {
        return toolError("This company already has a pending invitation for that email. Ask the invitee to use the existing accept link.");
      }
      const invitationId = generateId({ model: "invitation" }) || crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
      await adapter.create({
        model: "invitation",
        data: {
          id: invitationId,
          organizationId: tenant.orgId,
          email,
          role,
          status: "pending",
          expiresAt,
          createdAt: new Date(),
          inviterId: tenant.userId
        },
        forceAllowId: true
      });
      const structured = {
        scope: "verified signed-in company" as const,
        email,
        role,
        invitationId,
        acceptUrl: acceptUrl(invitationId),
        note: "No email was sent. Share this link with the invitee; they must sign in with a verified account using this email address."
      };
      return {
        content: [{ type: "text", text: `Invitation created for ${email} (${role}). ${structured.note}\n${structured.acceptUrl}` }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("invite_member failed:", error instanceof Error ? error.name : "UnknownError");
      return toolError("Could not create the invitation right now. No invitation was saved.");
    }
  });

  server.registerTool("remove_member", {
    title: "Remove a company member",
    description: "Owner only. Remove a person from the signed-in company by email. Their access tokens stop working on the next request because membership is re-checked every request. This tool never accepts a company or user ID.",
    inputSchema: removeInputSchema,
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      email: z.string(),
      removedRole: roleSchema,
      note: z.string()
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ email, confirmationToken }, ctx) => {
    if (tenant.role !== "owner") return toolError(forbid("remove_member", ["owner"]));

    const confirmation = await confirmDestructiveAction({
      ctx,
      codec: confirmations,
      supportsElicitation: Boolean(server.server.getClientCapabilities()?.elicitation),
      tool: "remove_member",
      action: `Removing ${email} from this company deletes their membership, and their access tokens stop working on the next request.`,
      expected: email,
      args: { email },
      token: confirmationToken
    });
    if (!confirmation.proceed) return confirmation.result;

    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const { adapter } = await getAuthContext();
      const found = await findMemberByEmail(adapter, tenant, email);
      if (!found) {
        return toolError("No member with that email exists in this company.");
      }
      if (found.user.id === tenant.userId) {
        return toolError("You cannot remove your own membership.");
      }
      if (found.member.role === "owner") {
        const owners = await adapter.count({
          model: "member",
          where: [
            { field: "organizationId", value: tenant.orgId },
            { field: "role", value: "owner" }
          ]
        });
        if (owners <= 1) {
          return toolError("You cannot remove the last owner of this company.");
        }
      }
      await adapter.delete({
        model: "member",
        where: [
          { field: "id", value: found.member.id },
          { field: "organizationId", value: tenant.orgId }
        ]
      });
      const stillMember = await adapter.findOne<MemberRecord>({
        model: "member",
        where: [{ field: "id", value: found.member.id }]
      });
      if (stillMember) {
        return toolError("The member could not be removed. Check the member list and try again.");
      }
      const structured = {
        scope: "verified signed-in company" as const,
        email,
        removedRole: normalizeRole(found.member.role),
        note: "Membership was removed. Any existing access token loses company access on the next request."
      };
      return {
        content: [{ type: "text", text: `Removed ${email} (${structured.removedRole}) from this company. ${structured.note}` }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("remove_member failed:", error instanceof Error ? error.name : "UnknownError");
      return toolError("Could not remove the member right now. No membership was changed.");
    }
  });
}
