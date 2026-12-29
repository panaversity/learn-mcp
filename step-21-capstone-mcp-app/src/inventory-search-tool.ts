import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readScope } from "./scopes";
import { safePostgresErrorSummary } from "./postgres";
import type { ToolTenantContext } from "./tenant";
import { searchInventoryPassages } from "./inventory-search";
import { abstain } from "./search";
import { untrusted } from "./untrusted";
import { embedTexts } from "./embedding";

async function defaultEmbedQuery(query: string, ai: Ai | undefined): Promise<number[] | null> {
  if (!ai) return null;
  const vectors = await embedTexts([query], { ai });
  return vectors.length > 0 ? vectors[0] : null;
}

export function registerInventorySearchTool(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  ai: Ai | undefined,
  options?: { embedTexts?: (query: string) => Promise<number[]> }
): void {
  const embedQuery = options?.embedTexts ?? ((query: string) => defaultEmbedQuery(query, ai));
  server.registerTool("search_inventory_documents", {
    title: "Search inventory documents",
    description: "Search this company's product descriptions and supplier terms by meaning. Use for questions like damaged-goods rules or which product matches a need. Returns cited passages or abstains when the documents do not support an answer.",
    inputSchema: z.object({ query: z.string().min(1).max(500) }).strict(),
    outputSchema: z.object({
      query: z.string(),
      abstained: z.boolean(),
      reason: z.string().optional(),
      hits: z.array(z.object({
        source: z.enum(["product_description", "supplier_terms"]),
        id: z.string(),
        name: z.string(),
        snippet: z.string(),
        score: z.number(),
        citation: z.string(),
        documentId: z.string().optional(),
        documentTitle: z.string().optional(),
        lineStart: z.number().optional(),
        lineEnd: z.number().optional(),
        sku: z.string().optional()
      }))
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope
  }, async ({ query }) => {
    if (!databaseUrl) {
      return { content: [{ type: "text", text: "Inventory database is not configured. Bind HYPERDRIVE for this Worker." }], isError: true };
    }
    try {
      const embedding = await embedQuery(query);
      if (!embedding) {
        const result = abstain(query, "Semantic search is unavailable because no embedding model is configured.");
        return { content: [{ type: "text", text: untrusted("inventory search results", result.reason ?? "No answer.")}], structuredContent: result as unknown as Record<string, unknown> };
      }
      const result = await searchInventoryPassages(tenant, databaseUrl, query, embedding);
      const summary = result.abstained
        ? (result.reason ?? "No sufficiently relevant company document passage was found.")
        : `Found ${result.hits.length} cited passage(s). Top: ${result.hits[0]?.citation ?? "none"}`;
      return { content: [{ type: "text", text: untrusted("inventory search results", summary) }], structuredContent: result as unknown as Record<string, unknown> };
    } catch (error) {
      console.error("search_inventory_documents failed:", safePostgresErrorSummary(error));
      return { content: [{ type: "text", text: "Could not search company documents right now. Try again shortly." }], isError: true };
    }
  });
}
