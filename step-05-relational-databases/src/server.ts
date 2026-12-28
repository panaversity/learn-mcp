import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./auth/caller";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetCurrentUser } from "./tools/get-current-user";
import { registerListCompanyMembers } from "./tools/list-company-members";

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once per request,
 * so no tool state can leak from one request (or one user) to the next.
 * Each tool lives in its own file under src/tools/ and registers itself here.
 *
 * `caller` is the verified user, company and role for THIS request (see
 * auth/caller.ts). Tools receive it from here, never from their arguments.
 *
 * From step 5 the business data is in Neon Postgres (DATABASE_URL), and each
 * tool opens its own short connection (db/client.ts). Sign-in data stays in D1.
 */
export function createServer(caller: Caller): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.5.0" });

  // Who am I, and who else is in my company (both from D1).
  registerGetCurrentUser(server, caller);
  registerListCompanyMembers(server, env.DB, caller);

  // The sales data (Neon). All three only read, and only the caller's company.
  registerDescribeSchema(server, env.DATABASE_URL, caller);
  registerAnswerBusinessQuestion(server, env.DATABASE_URL, caller);
  registerCompareDesigns(server, env.DATABASE_URL, caller);

  return server;
}
