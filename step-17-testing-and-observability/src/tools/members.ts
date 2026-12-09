import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { z } from "zod";
import { getAuth } from "../auth/auth";
import { confirmationInput, splitConfirmation, type Confirmations } from "../security/confirmations";
import type { TenantContext } from "../tenant";
import { adminOnly, toolError, withErrorHandling } from "./errors";

/**
 * Admin-only company membership tools, on Better Auth's organization plugin
 * tables in D1 (book lesson 18.14: a company's life).
 *
 * Both act on the tenant's OWN company only: the company comes from the token,
 * and the person is named by email, never by an id. A removal takes effect on
 * the removed person's very next call, because every request re-reads
 * membership (src/tenant/context.ts), even though their token stays valid
 * until it expires.
 *
 * Why "add" rather than an emailed invitation link: the plugin's invite and
 * accept endpoints need a browser session for both people, and email
 * verification (auth.ts sets requireEmailVerificationOnInvitation). This
 * server has neither an MCP-side session nor email sending yet. So
 * invite_member uses the plugin's server-side addMember for someone who
 * already has an account. The catch (SECURITY.md R4, accepted for now): sign-up
 * doesn't verify emails, so the admin must be sure the account's email really
 * belongs to that person. Step 16 makes invite_member answer the same way
 * whether or not an account exists; list_company_members still shows who
 * joined, so this removes the one-call check, not every way to learn it.
 */

const emailInput = z.object({
  email: z.string().trim().toLowerCase().email("Give the person's email address, e.g. sara@example.com.").max(254).describe("The email the person signed up with."),
});

const inviteInput = emailInput.extend({
  role: z.enum(["member", "admin"]).default("member").describe("member (the default) or admin. Admins can change settings and manage members."),
});

// Step 16: remove_member also takes the two-call confirmation fields (src/security/confirmations.ts).
const removeInput = emailInput.extend(confirmationInput);

const memberOutput = z.object({ email: z.string(), name: z.string(), role: z.enum(["member", "admin"]) });

// Step 16 (SECURITY.md R4): invite_member answers the same way whether or not
// the email has an account, and whether or not that person was already in the
// company, so the tool can't be used to find out who has an account here.
const inviteOutput = z.object({ email: z.string(), role: z.enum(["member", "admin"]), company: z.string() });

type UserRow = { id: string; name: string; email: string };

async function findUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
  return db.prepare(`select "id" as id, "name" as name, "email" as email from "user" where lower("email") = ?`).bind(email).first<UserRow>();
}

async function roleIn(db: D1Database, orgId: string, userId: string): Promise<string | null> {
  const row = await db.prepare(`select "role" as role from "member" where "organizationId" = ? and "userId" = ?`).bind(orgId, userId).first<{ role: string }>();
  return row?.role ?? null;
}

const isAdmin = (role: string) => role.split(",").map((r) => r.trim()).includes("admin");

export function registerInviteMember(server: McpServer, db: D1Database, tenant: TenantContext): void {
  server.registerTool(
    "invite_member",
    {
      title: "Add a person to the company (admins only)",
      description:
        "Add someone who already has an account on this server to the signed-in company, as a member (default) or admin, by their email. They can then connect and choose this company. For privacy, the answer is the same whether or not an account uses that email: if the person doesn't appear in list_company_members afterwards, ask them to sign up (by connecting the app once) and call this again. Sign-up doesn't verify emails, so confirm with the person, outside the chat, that they created the account. Only company admins may use this. Confirm the email and role with the user before calling, because the person gets access to the company's data.",
      inputSchema: inviteInput,
      outputSchema: inviteOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling("invite_member", async ({ email, role }: z.infer<typeof inviteInput>) => {
      const refused = adminOnly(tenant, "add people to the company");
      if (refused) return refused;

      const user = await findUserByEmail(db, email);
      const existing = user ? await roleIn(db, tenant.orgId, user.id) : null;
      // Only a real account that isn't in the company yet is added. Someone
      // already in it keeps their current role (an admin is never demoted here).
      if (user && existing === null) {
        // The organization plugin's server-side API: always for the tenant's own company.
        await getAuth().api.addMember({ body: { userId: user.id, role, organizationId: tenant.orgId } });
        console.log(JSON.stringify({ event: "member_added", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, target_user_id: user.id, role }));
      } else {
        // The log may say what happened (operators need it); the caller may not.
        console.log(JSON.stringify({ event: "member_add_skipped", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, reason: user ? "already_member" : "no_account" }));
      }

      // The same words and the same structure in all three cases.
      const result = { email, role, company: tenant.orgName };
      return {
        content: [{
          type: "text",
          text:
            `Done. If an account uses ${email}, that person is now in ${tenant.orgName} (as ${role}, or with the role they already had). ` +
            `Check with list_company_members. If they aren't listed, they have no account yet: ask them to sign up by connecting the app once, then add them again. ` +
            `Sign-up doesn't verify email addresses, so make sure, outside this chat, that the account is really theirs.`,
        }],
        structuredContent: result,
      };
    }, { writes: true, scope: SCOPE.admin, tenant, checkWith: "list_company_members" }),
  );
}

export function registerRemoveMember(server: McpServer, db: D1Database, tenant: TenantContext, confirmations: Confirmations): void {
  server.registerTool(
    "remove_member",
    {
      title: "Remove a person from the company (admins only)",
      description:
        "Remove someone from the signed-in company by their email. They lose access to the company's data on their very next request, even if their app is still connected. Their account and their other companies are not affected, and the company's orders stay. The company's last admin can't be removed. Only company admins may use this. The user is asked to confirm by typing the person's email; if this answers \"Confirmation needed\", follow its instructions.",
      inputSchema: removeInput,
      outputSchema: memberOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling("remove_member", async (input: z.infer<typeof removeInput>, ctx?: ServerContext) => {
      const { args, answer } = splitConfirmation(input);
      const { email } = args;
      const refused = adminOnly(tenant, "remove people from the company");
      if (refused) return refused;

      const user = await findUserByEmail(db, email);
      const role = user ? await roleIn(db, tenant.orgId, user.id) : null;
      // The same answer whether the account doesn't exist or isn't in this
      // company, so this tool can't be used to find out who has an account.
      if (!user || role === null) return toolError(`${email} is not a member of ${tenant.orgName}. Nothing changed.`);

      // Never leave a company without an admin: nobody could manage it again.
      if (isAdmin(role)) {
        const admins = await db
          .prepare(`select count(*) as n from "member" where "organizationId" = ? and ("role" = 'admin' or "role" like 'admin,%' or "role" like '%,admin' or "role" like '%,admin,%')`)
          .bind(tenant.orgId)
          .first<{ n: number }>();
        if ((admins?.n ?? 0) <= 1) {
          return toolError(`${email} is the only admin of ${tenant.orgName}, so they can't be removed. Make someone else an admin first.`);
        }
      }

      // Step 16 (SECURITY.md R2): the user confirms, by typing the email, before anything changes.
      const gate = await confirmations.confirm(ctx, {
        tool: "remove_member",
        args,
        summary: `This removes ${user.name} <${user.email}> (${isAdmin(role) ? "an admin" : "a member"}) from ${tenant.orgName}. They lose access to the company's data on their next request. Their account, their other companies and the company's orders stay.`,
        expect: user.email,
        expectLabel: `their email address, ${user.email}`,
        answer,
      });
      if (gate) return gate;

      // Better Auth's remove-member endpoint needs a browser session, which an
      // MCP call doesn't have, so the row goes directly. Scoped to the tenant's
      // company: an admin can never remove anyone from another company.
      await db.prepare(`delete from "member" where "organizationId" = ? and "userId" = ?`).bind(tenant.orgId, user.id).run();
      // Their browser sessions may still have this company active; clear it, so
      // a later connect shows the company picker again.
      await db.prepare(`update "session" set "activeOrganizationId" = null where "userId" = ? and "activeOrganizationId" = ?`).bind(user.id, tenant.orgId).run();
      console.log(JSON.stringify({ event: "member_removed", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, target_user_id: user.id }));
      const result = { email: user.email, name: user.name, role: isAdmin(role) ? ("admin" as const) : ("member" as const) };
      return {
        content: [{ type: "text", text: `Removed ${user.name} <${user.email}> from ${tenant.orgName}. They lose access on their next request.` }],
        structuredContent: result,
      };
    }, { writes: true, scope: SCOPE.admin, tenant, checkWith: "list_company_members" }),
  );
}
