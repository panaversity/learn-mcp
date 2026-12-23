import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";

const outputSchema = z.object({
  userId: z.string(),
  companyId: z.string(),
  companyName: z.string(),
  role: z.enum(["admin", "member"]),
});

/**
 * Tells the model who is signed in, which company this connection is for, and
 * the user's role. Everything comes from the verified token and the membership
 * table (see auth/caller.ts), never from the model, so it takes no input.
 */
export function registerGetCurrentUser(server: McpServer, caller: Caller): void {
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
    async () => {
      const result = { userId: caller.userId, companyId: caller.orgId, companyName: caller.orgName, role: caller.role };
      return {
        content: [{ type: "text", text: `Signed in to ${caller.orgName} as ${caller.role}.` }],
        structuredContent: result,
      };
    },
  );
}
