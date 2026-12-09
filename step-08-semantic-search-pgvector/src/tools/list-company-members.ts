import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { toolError, withErrorHandling } from "./errors";

const inputSchema = z.object({
  limit: z
    .number()
    .int("limit must be a whole number.")
    .min(1, "limit must be at least 1.")
    .max(100, "limit can be at most 100: use nextCursor to page through more members.")
    .default(50)
    .describe("How many members to return, from 1 to 100. Defaults to 50."),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/, "cursor must be the nextCursor from a previous list_company_members result.")
    .optional()
    .describe("Leave out for the first page. To get the next page, pass the nextCursor from the previous result."),
});

const outputSchema = z.object({
  members: z.array(
    z.object({
      name: z.string(),
      email: z.string(),
      role: z.string().describe("admin or member."),
      joinedAt: z.string().describe("ISO 8601 timestamp in UTC."),
    }),
  ),
  nextCursor: z.string().optional().describe("Present only when more members exist."),
});

/**
 * Admin-only: who belongs to the tenant's company. The company is always the
 * tenant's own (from the verified token), never an argument, so even an admin
 * can't list another company's people.
 */
export function registerListCompanyMembers(server: McpServer, db: D1Database, tenant: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in the signed-in user's company with their name, email, role (admin or member) and when they joined. Only company admins may use this; for anyone else it returns a permission error. Use it when an admin asks who is on the team or who has admin rights.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("list_company_members", async ({ limit, cursor }: z.infer<typeof inputSchema>) => {
      // The role was read from the database for this request (auth/tenant.ts),
      // so a demoted admin loses access on their very next call.
      if (tenant.role !== "admin") {
        // 403-style: a normal tool error, so the model can explain it to the user rather than retry.
        return toolError(
          `Forbidden (403): only admins of ${tenant.orgName} can list its members, and you are a member. Ask one of the company's admins if you need this list. Don't retry this call.`,
        );
      }

      const offset = cursor ? Number(cursor) : 0;
      // Fetch one extra row to know whether another page exists.
      const { results } = await db
        .prepare(
          `select u."name" as name, u."email" as email, m."role" as role, m."createdAt" as joinedAt
             from "member" m join "user" u on u."id" = m."userId"
            where m."organizationId" = ?
            order by m."createdAt", m."id"
            limit ? offset ?`,
        )
        .bind(tenant.orgId, limit + 1, offset)
        .all<{ name: string; email: string; role: string; joinedAt: string | number }>();

      const page = results.slice(0, limit);
      const members = page.map((m) => ({ name: m.name, email: m.email, role: m.role, joinedAt: new Date(m.joinedAt).toISOString() }));
      const nextCursor = results.length > limit ? String(offset + limit) : undefined;
      const lines = members.map((m) => `- ${m.name} <${m.email}>, ${m.role}`);
      const more = nextCursor ? "\nMore members exist: call list_company_members again with the nextCursor." : "";
      return {
        content: [{ type: "text", text: `${members.length} member(s) of ${tenant.orgName}:\n${lines.join("\n")}${more}` }],
        structuredContent: { members, ...(nextCursor ? { nextCursor } : {}) },
      };
    }, { tenant }),
  );
}
