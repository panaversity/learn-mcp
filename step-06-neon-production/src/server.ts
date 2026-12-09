import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./auth/caller";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCreateOrder } from "./tools/create-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetCurrentUser } from "./tools/get-current-user";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListOrders } from "./tools/list-orders";

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once per request,
 * so no tool state can leak from one request (or one user) to the next.
 * Each tool lives in its own file under src/tools/ and registers itself here.
 *
 * `caller` is the verified user, company and role for THIS request (see
 * auth/caller.ts). Tools receive it from here, never from their arguments.
 *
 * The business data is in Neon Postgres, reached through Hyperdrive from step
 * 6, and each tool opens its own short connection (db/client.ts). Opening one is
 * cheap now: Hyperdrive hands out an already-open connection from its pool.
 * Sign-in data stays in D1.
 */
export function createServer(caller: Caller): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.6.0" });

  // Who am I, and who else is in my company (both from D1).
  registerGetCurrentUser(server, caller);
  registerListCompanyMembers(server, env.DB, caller);

  // The sales data (Neon), always only the caller's company.
  // Through Hyperdrive, as the stockroom_app role (see wrangler.jsonc).
  const databaseUrl = env.HYPERDRIVE.connectionString;
  registerDescribeSchema(server, databaseUrl, caller);
  registerAnswerBusinessQuestion(server, databaseUrl, caller);
  registerCompareDesigns(server, databaseUrl, caller);
  // Step 6: paging through orders, and summaries sized for the model's context.
  registerListOrders(server, databaseUrl, caller);
  registerGetSalesSummary(server, databaseUrl, caller);
  // The first tool that writes: one order and its lines, in one transaction.
  registerCreateOrder(server, databaseUrl, caller);

  return server;
}
