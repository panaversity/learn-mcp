import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { withErrorHandling } from "./errors";

const outputSchema = z.object({
  companies: z.array(
    z.object({
      name: z.string(),
      role: z.enum(["admin", "member"]),
      current: z.boolean().describe("True for the company this connection works in."),
    }),
  ),
  how_to_switch: z.string(),
});

/**
 * Which companies the signed-in user belongs to. It never switches company:
 * a token speaks for the one company chosen when the app connected (book
 * lesson 18.10), so working in another company means reconnecting and
 * choosing it on the company picker. No company ids are shown: the model
 * never needs one, and no tool would accept one.
 */
export function registerListMyCompanies(server: McpServer, db: D1Database, tenant: TenantContext): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company the signed-in user belongs to, with their role in each, and mark the one this connection works in. This connection can only ever work in that one company; no tool switches it. If the user wants to work in another company, tell them to disconnect and reconnect this app (in Claude: Settings, Connectors; in ChatGPT: the app's settings) and choose that company on the sign-in page.",
      inputSchema: z.object({}),
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("list_my_companies", async () => {
      // The user comes from the tenant context (the verified token), never from input.
      const { results } = await db
        .prepare(
          `select o."id" as id, o."name" as name, m."role" as role
             from "member" m join "organization" o on o."id" = m."organizationId"
            where m."userId" = ?
            order by o."name"`,
        )
        .bind(tenant.userId)
        .all<{ id: string; name: string; role: string }>();
      const companies = results.map((c) => ({
        name: c.name,
        role: c.role.split(",").map((r) => r.trim()).includes("admin") ? ("admin" as const) : ("member" as const),
        current: c.id === tenant.orgId,
      }));
      const how_to_switch =
        "This connection works only in the company marked current. To work in another one, disconnect and reconnect this app, and choose that company when you sign in.";
      const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? " <- this connection" : ""}`);
      return {
        content: [{ type: "text", text: `You belong to ${companies.length} compan${companies.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}\n${how_to_switch}` }],
        structuredContent: { companies, how_to_switch },
      };
    }, { tenant }),
  );
}
