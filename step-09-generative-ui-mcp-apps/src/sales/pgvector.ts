// Step 08 pgvector tools. Search by meaning inside the same Neon DB + same FORCE RLS + same forTenant.
// org_id always verified token; never tool input. cite document+line+similarity; abstain below threshold. read-only search.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { isAdminRole } from "../tenant/tenant.js";
import type { TenantContext } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import { embed, splitPassages, toVectorLiteral, type AiLike } from "./embed.js";
import { EMBEDDING_DIMS } from "./embed.js";

export const SIMILARITY_THRESHOLD = 0.3; // tuned; below -> abstain. NOTES records chosen threshold.
export const MAX_DOCUMENT_CHARS = 200_000;
export const MAX_PASSAGES_PER_DOC = 500;

export const SearchSalesPolicyInput = z.object({ query: z.string().min(1).max(2000).describe("Question in your own words.") }).strict();
export const CitedPassageSchema = z.object({ document_id: z.string(), document: z.string(), line: z.number().int(), content: z.string(), similarity: z.number() }).strict();
export const SearchSalesPolicyOutput = z.object({ passages: z.array(CitedPassageSchema).max(3), abstained: z.boolean(), message: z.string().optional() }).strict();

export const FindProductsInput = z.object({ query: z.string().min(1).max(2000).describe("Find products by meaning from their descriptions.") }).strict();
export const FindProductsOutput = z.object({ products: z.array(z.object({ product_id: z.string(), name: z.string(), description: z.string().nullable(), similarity: z.number() }).strict()) }).strict();

export const SetProductDescriptionInput = z.object({
  product_id: z.string().trim().min(1).max(200).describe("Existing product in THIS company to describe."),
  description: z.string().trim().min(1).max(2000).describe("Truthful plain-language product description; no invented attributes."),
}).strict();
export const SetProductDescriptionOutput = z.object({ product_id: z.string(), description_updated: z.literal(true), embedding_updated: z.literal(true) }).strict();

export function assertValidEmbedding(vec: unknown): asserts vec is number[] {
  if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMS || vec.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    throw new Error(`embedding must contain exactly ${EMBEDDING_DIMS} finite numbers.`);
  }
}

export const AddPolicyDocumentInput = z.object({
  document_id: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/i),
  title: z.string().min(1).max(300),
  content: z.string().min(1).max(MAX_DOCUMENT_CHARS),
}).strict();
export const AddPolicyDocumentOutput = z.object({ document_id: z.string(), passages: z.number().int(), replaced: z.boolean() }).strict();

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const ADMIN_WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function ok(s: Record<string, unknown>, t: string) { return { content: [{ type: "text" as const, text: t }], structuredContent: s }; }
function err(t: string) { return { content: [{ type: "text" as const, text: t }], isError: true as const }; }

export function registerVectorTools(server: McpServer, router: TenantRouter, caller: TenantContext, ai: AiLike | undefined, adminCheck: (c: TenantContext) => Promise<boolean>): void {
  const orgId = caller.orgId; // verified; never input

  server.registerTool("search_sales_policy", {
    title: "Search sales policy",
    description:
      "Read-only: search THIS company's sales-policy documents BY MEANING. Returns up to 3 passages, each CITING document + line + similarity. " +
      "If nothing is close enough, returns abstained:true with a message to say the policies don't cover it. No org/user IDs accepted.",
    inputSchema: SearchSalesPolicyInput, outputSchema: SearchSalesPolicyOutput, annotations: READ_ONLY,
  }, async (args) => {
    try {
      const qvec = await embed(ai, args.query, { test: !ai });
      const vec = toVectorLiteral(qvec);
      const rows = await router.forTenant(caller, async (db) => {
        const r = await db.query(
          `SELECT document_id, line, content, p.title AS document, 1 - (embedding <=> $1::vector) AS similarity
             FROM policy_passages pp JOIN policy_documents p USING (org_id, document_id)
            WHERE pp.org_id=$2 AND pp.embedding IS NOT NULL
            ORDER BY pp.embedding <=> $1::vector
            LIMIT 3`,
          [vec, orgId],
        );
        return r.rows as Array<{ document_id: string; line: number; content: string; document: string; similarity: number }>;
      });
      const passages = rows
        .map((r) => ({ document_id: r.document_id, document: r.document, line: Number(r.line), content: r.content, similarity: Number(r.similarity) }))
        .filter((p) => p.similarity >= SIMILARITY_THRESHOLD);
      if (passages.length === 0) {
        return ok({ passages: [], abstained: true, message: "The policies don't cover this; say so." }, "No passage close enough; abstained.");
      }
      return ok({ passages, abstained: false }, `${passages.length} cited passage(s).`);
    } catch { return err("Could not search sales policy."); }
  });

  server.registerTool("find_products", {
    title: "Find products by meaning",
    description: "Read-only: find THIS company's products by meaning from their descriptions. Returns product + similarity. No org/user IDs accepted.",
    inputSchema: FindProductsInput, outputSchema: FindProductsOutput, annotations: READ_ONLY,
  }, async (args) => {
    try {
      const qvec = await embed(ai, args.query, { test: !ai });
      const vec = toVectorLiteral(qvec);
      const products = await router.forTenant(caller, async (db) => {
        const r = await db.query(
          `SELECT product_id, name, description, 1 - (description_embedding <=> $1::vector) AS similarity
             FROM products WHERE org_id=$2 AND description_embedding IS NOT NULL
            ORDER BY description_embedding <=> $1::vector LIMIT 5`,
          [vec, orgId],
        );
        return (r.rows as Array<{ product_id: string; name: string; description: string | null; similarity: number }>).map((x) => ({ ...x, similarity: Number(x.similarity) }));
      });
      return ok({ products }, `${products.length} product(s).`);
    } catch { return err("Could not find products."); }
  });

  server.registerTool("set_product_description", {
    title: "Set product description + embedding",
    description:
      "ADMIN ONLY. Set a truthful description on an EXISTING product in THIS company and generate/store its 1,024-dimensional `@cf/baai/bge-m3` embedding. " +
      "Replaces only `description` + `description_embedding`; product identity, price, category and tenant cannot be changed. No invented attributes.",
    inputSchema: SetProductDescriptionInput, outputSchema: SetProductDescriptionOutput, annotations: ADMIN_WRITE,
  }, async (args) => {
    try {
      if (!(await adminCheck(caller))) return err("FORBIDDEN: admin role required.");
      const productId = args.product_id.trim();
      const description = args.description.trim();
      if (!productId || !description) return err("product_id and description must not be empty.");
      return await router.forTenant(caller, async (db) => {
        const existing = await db.query(
          `SELECT product_id FROM products WHERE product_id=$1 AND org_id=$2 FOR UPDATE`,
          [productId, orgId],
        );
        if (existing.rowCount !== 1) return err("Product not found in your company.");
        const vec = await embed(ai, description, { test: !ai });
        assertValidEmbedding(vec);
        const vectorLiteral = toVectorLiteral(vec);
        const updated = await db.query(
          `UPDATE products SET description=$1, description_embedding=$2::vector
            WHERE product_id=$3 AND org_id=$4
            RETURNING product_id`,
          [description, vectorLiteral, productId, orgId],
        );
        if (updated.rowCount !== 1) return err("Product not found in your company.");
        return ok({ product_id: productId, description_updated: true, embedding_updated: true }, `Product description + embedding updated: ${productId}.`);
      });
    } catch { return err("Could not set product description; no changes were made."); }
  });

  server.registerTool("add_policy_document", {
    title: "Add policy document",
    description:
      "ADMIN ONLY. Add/replace one policy document for THIS company: split into one passage per rule, embed each via Workers AI, store, replacing the previous version, in ONE transaction. " +
      "Clear error for members and for documents that are too large. No org/user IDs accepted.",
    inputSchema: AddPolicyDocumentInput, outputSchema: AddPolicyDocumentOutput, annotations: ADMIN_WRITE,
  }, async (args) => {
    try {
      if (!(await adminCheck(caller))) return err("FORBIDDEN: admin role required.");
      if (args.content.length > MAX_DOCUMENT_CHARS) return err("document too large.");
      const passages = splitPassages(args.content);
      if (passages.length === 0) return err("no passages found.");
      if (passages.length > MAX_PASSAGES_PER_DOC) return err("too many passages; document too large.");
      // embed OUTSIDE the write txn; then replace atomically inside forTenant
      const embedded = await Promise.all(passages.map(async (p) => ({ ...p, embedding: toVectorLiteral(await embed(ai, p.content, { test: !ai })) })));
      const replaced = await router.forTenant(caller, async (db) => {
        const existed = await db.query(`SELECT 1 AS ok FROM policy_documents WHERE org_id=$1 AND document_id=$2`, [orgId, args.document_id]);
        await db.query(`DELETE FROM policy_documents WHERE org_id=$1 AND document_id=$2`, [orgId, args.document_id]); // cascade removes old passages
        await db.query(`INSERT INTO policy_documents (org_id, document_id, title, content, updated_at) VALUES ($1,$2,$3,$4, now())`, [orgId, args.document_id, args.title, args.content]);
        for (const p of embedded) {
          await db.query(`INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)`, [orgId, args.document_id, p.line, p.content, p.embedding]);
        }
        return existed.rows.length > 0;
      });
      return ok({ document_id: args.document_id, passages: embedded.length, replaced }, `Stored ${embedded.length} passage(s).`);
    } catch { return err("Could not add policy document; no changes were made."); }
  });
}
