import type { McpServer } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { playbookInput, playbookSchema, updatePlaybook, type PlaybookChange } from "../playbook/store";
import type { TenantContext } from "../tenant";
import { adminOnly, toolError, withErrorHandling } from "./errors";

/**
 * Step 10: admins only. Saves the company's sales playbook as plain data
 * (migration 0011). The server renders it into the company-playbook skill as
 * quoted data (src/skills/company-playbook.ts), and every save bumps the
 * skill's version, so a client that approved the old one asks again.
 */
export function registerUpdateCompanyPlaybook(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update the company playbook (admins only)",
      description:
        "Change the signed-in company's sales playbook, which its company-playbook skill shows: the monthly revenue target, the product terms (one line, up to 600 characters) and up to 5 sign-off steps for large orders (one line each, up to 200 characters). Give only the fields to change; signoff_steps replaces the whole list. Only company admins may use this. Call it directly: it checks the role itself and returns a clear permission error for members, so there is no need to check the role (get_current_user) first. Every save makes a new version of the company-playbook skill.",
      inputSchema: playbookInput,
      outputSchema: playbookSchema,
      // Not destructive (the old values can be typed again). Not idempotent:
      // every call makes a new version, even with the same values.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling("update_company_playbook", async (change: PlaybookChange) => {
      const refused = adminOnly(tenant, "change the company playbook");
      if (refused) return refused;
      const playbook = await updatePlaybook(databaseUrl, tenant, change);
      if (playbook.version === 0) return toolError("The playbook could not be saved. Try again.");
      // Who changed which fields, never the text itself.
      console.log(JSON.stringify({ event: "company_playbook_updated", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, fields: Object.keys(change), version: playbook.version }));
      const text = `Saved. ${tenant.orgName}'s playbook is now version ${playbook.version}. The company-playbook skill has changed, so apps that loaded it may ask to approve it again.`;
      return { content: [{ type: "text", text }], structuredContent: playbook };
    }, { writes: true, scope: SCOPE.admin, tenant, checkWith: "the company-playbook skill" }),
  );
}
