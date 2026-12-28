import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { withErrorHandling } from "./errors";

const outputSchema = z.object({
  userId: z.string(),
  companyId: z.string(),
  companyName: z.string(),
  role: z.enum(["admin", "member"]),
});

/**
 * Tells the model who is signed in, which company this connection is for, and
 * the user's role. Everything comes from the verified token and the membership
 * table (see auth/tenant.ts), never from the model, so it takes no input.
 */
export function registerGetCurrentUser(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_current_user",
    {
      title: "Who am I signed in as?",
      description:
        "Return the signed-in user's id, the company this connection is for, and the user's role in it (admin or member). Use this when the user asks who they are signed in as or which company they are working in, or before suggesting an admin-only action.",
      inputSchema: z.object({}),
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    // Step 16: wrapped like every other tool, so its calls are in the audit log too.
    withErrorHandling("get_current_user", async () => {
      const result = { userId: tenant.userId, companyId: tenant.orgId, companyName: tenant.orgName, role: tenant.role };
      return {
        content: [{ type: "text" as const, text: `Signed in to ${tenant.orgName} as ${tenant.role}.` }],
        structuredContent: result,
      };
    }, { tenant }),
  );
}
