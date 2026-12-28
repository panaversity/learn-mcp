import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { embed } from "../retrieval/embed";
import { nearestProducts, round3, thresholdsFor } from "../retrieval/search";
import type { TenantContext } from "../tenant";
import { withErrorHandling } from "./errors";

const inputSchema = z.object({
  need: z
    .string()
    .trim()
    .min(3, "need needs at least 3 characters.")
    .max(300, "need can be at most 300 characters.")
    .describe("What the customer wants the product for, in their own words, e.g. 'something to listen to music without wires' or 'a way to back up photos'."),
  limit: z.number().int("limit must be a whole number.").min(1, "limit must be at least 1.").max(10, "limit can be at most 10.").default(5).describe("Most products to return, 1 to 10. Defaults to 5."),
});
type Input = z.infer<typeof inputSchema>;

const productSchema = z.object({
  product_id: z.number(),
  name: z.string(),
  category: z.string(),
  list_price: z.number(),
  description: z.string(),
  similarity: z.number(),
});

const outputSchema = z.object({
  abstained: z.boolean(),
  products: z.array(productSchema),
  message: z.string(),
  threshold: z.number(),
});

export function registerFindProducts(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "find_products",
    {
      title: "Find products by what they're for",
      description:
        "Find products in the signed-in company's catalog by meaning, from their descriptions, when the user describes a need rather than a product name ('something to listen to music without wires', 'a way to back up photos'). Returns the closest products with category, list price in US dollars, description and similarity, best first. Recommend only products it returns, and say which description you relied on. If abstained is true, nothing in the catalog fits: say so rather than suggesting a product. For an exact name or code use list_orders or answer_business_question instead. It only reads, and only this company's catalog.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling(
      "find_products",
      async ({ need, limit }: Input) => {
        const { model, vectors } = await embed(env, [need]);
        const threshold = thresholdsFor(model).product;
        const hits = await forTenant({ tenant, databaseUrl }, (db) => nearestProducts(db, tenant.orgId, vectors[0]!, model, limit), { readOnly: true });
        const products = hits.filter((h) => h.similarity >= threshold).map((h) => ({ ...h, similarity: round3(h.similarity) }));
        console.log(JSON.stringify({ event: "product_search", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, model, abstained: products.length === 0, best: hits[0] ? round3(hits[0].similarity) : null, returned: products.length }));

        if (products.length === 0) {
          const message =
            hits.length === 0
              ? `${tenant.orgName}'s products have no descriptions to search yet. Tell the user, and offer to look products up by name instead.`
              : `Nothing in ${tenant.orgName}'s catalog is close enough to that need (best match ${round3(hits[0]!.similarity)}, below the ${threshold} threshold). Tell the user no product fits; don't suggest one anyway.`;
          return { content: [{ type: "text", text: message }], structuredContent: { abstained: true, products: [], message, threshold } };
        }
        const message = `The closest products in ${tenant.orgName}'s catalog, best first. Recommend only these, and mention the description you relied on.`;
        const text = [message, ...products.map((p) => `- ${p.name} (${p.category}, $${p.list_price.toFixed(2)}, similarity ${p.similarity}): ${p.description}`)].join("\n");
        return { content: [{ type: "text", text }], structuredContent: { abstained: false, products, message, threshold } };
      },
      { tenant },
    ),
  );
}
