import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getAuth } from "../auth/auth";
import type { TenantContext } from "../tenant";
import { adminOnly, InputProblem, toolError, withErrorHandling } from "./errors";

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
 * already has an account. The catch, noted for step 16's hardening: sign-up
 * doesn't verify emails yet, so the admin must be sure the account's email
 * really belongs to that person.
 */

const emailInput = z.object({
  email: z.string().trim().toLowerCase().email("Give the person's email address, e.g. sara@example.com.").max(254).describe("The email the person signed up with."),
});

const inviteInput = emailInput.extend({
  role: z.enum(["member", "admin"]).default("member").describe("member (the default) or admin. Admins can change settings and manage members."),
});

const memberOutput = z.object({ email: z.string(), name: z.string(), role: z.enum(["member", "admin"]) });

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
        "Add someone who already has an account on this server to the signed-in company, as a member (default) or admin, by their email. They can then connect and choose this company. If they have no account yet, it says so: ask them to sign up first, then call it again. Only company admins may use this. Confirm the email and role with the user before calling, because the person gets access to the company's data.",
      inputSchema: inviteInput,
      outputSchema: memberOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("invite_member", async ({ email, role }: z.infer<typeof inviteInput>) => {
      const refused = adminOnly(tenant, "add people to the company");
      if (refused) return refused;

      const user = await findUserByEmail(db, email);
      if (!user) {
        throw new InputProblem(`No account uses ${email} yet. Ask them to sign up on this server first (it happens when they first connect the app), then add them again.`);
      }
      const existing = await roleIn(db, tenant.orgId, user.id);
      if (existing !== null) {
        return toolError(`${email} is already in ${tenant.orgName} as ${isAdmin(existing) ? "admin" : "member"}. Nothing changed.`);
      }

      // The organization plugin's server-side API: always for the tenant's own company.
      await getAuth().api.addMember({ body: { userId: user.id, role, organizationId: tenant.orgId } });
      console.log(JSON.stringify({ event: "member_added", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, target_user_id: user.id, role }));
      const result = { email: user.email, name: user.name, role };
      return {
        content: [{ type: "text", text: `Added ${user.name} <${user.email}> to ${tenant.orgName} as ${role}. They can now connect and choose ${tenant.orgName}.` }],
        structuredContent: result,
      };
    }, { writes: true, tenant, checkWith: "list_company_members" }),
  );
}

export function registerRemoveMember(server: McpServer, db: D1Database, tenant: TenantContext): void {
  server.registerTool(
    "remove_member",
    {
      title: "Remove a person from the company (admins only)",
      description:
        "Remove someone from the signed-in company by their email. They lose access to the company's data on their very next request, even if their app is still connected. Their account and their other companies are not affected, and the company's orders stay. The company's last admin can't be removed. Only company admins may use this. Always confirm with the user before calling.",
      inputSchema: emailInput,
      outputSchema: memberOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("remove_member", async ({ email }: z.infer<typeof emailInput>) => {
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
    }, { writes: true, tenant, checkWith: "list_company_members" }),
  );
}
