import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { WIDGET_URIS } from "./widgets.generated";
import type { ToolTenantContext } from "./tenant";
import { readScope } from "./scopes";

const directorySchema = z.object({
  name: z.literal("Stockroom Inventory"),
  summary: z.string(),
  transport: z.literal("Streamable HTTP"),
  authentication: z.literal("OAuth 2.1"),
  endpoints: z.object({ mcp: z.string().url(), privacy: z.string().url(), terms: z.string().url() }),
  capabilities: z.array(z.string()),
  widgets: z.array(z.object({ name: z.string(), uri: z.string() })),
  reviewPack: z.array(z.string())
});

export function registerDirectoryTools(server: McpServer, _tenant: ToolTenantContext, publicOrigin: string): void {
  server.registerTool("get_directory_listing", {
    title: "Get directory listing pack",
    description: "Return the current client directory submission details for Stockroom Inventory: service summary, public URLs, OAuth and MCP capabilities, widget resources, and review evidence to prepare.",
    inputSchema: z.object({}).strict(), outputSchema: directorySchema,
    _meta: { ui: { resourceUri: WIDGET_URIS.directory } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope
  }, async () => {
    const origin = new URL(publicOrigin).origin;
    const result = {
      name: "Stockroom Inventory" as const,
      summary: "A multi-tenant AI inventory and purchasing assistant for small distributors and retailers. Staff ask in Claude or ChatGPT; MCP tools and widgets show the right stock, reorder, purchase-order, report, event, and plan view.",
      transport: "Streamable HTTP" as const,
      authentication: "OAuth 2.1" as const,
      endpoints: { mcp: `${origin}/mcp`, privacy: `${origin}/privacy`, terms: `${origin}/terms` },
      capabilities: ["tools", "resources", "MCP Apps", "Skills over MCP", "Tasks", "Events"],
      widgets: Object.entries(WIDGET_URIS).map(([name, uri]) => ({ name, uri })),
      reviewPack: ["Privacy policy", "Terms of service", "Test account", "Three intent-selected screenshots", "Three-minute demo", "Cross-tenant test evidence", "Client acceptance results"]
    };
    return { content: [{ type: "text" as const, text: "Directory submission pack is ready to review." }], structuredContent: result };
  });
}
