// Step 08 pgvector tools. Search by meaning inside the same Neon DB + same FORCE RLS + same forTenant.
// org_id always comes from the verified token; never tool input. Every hit cites document + line + similarity;
// below the threshold the tool abstains. Read-only searches; the admin document write replaces one document atomically.
//
// The query helpers below are exported separately from the MCP wiring so tests can run the real SQL against a
// real pgvector database (including the cross-tenant "never returns another company's passage" test).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import type { SqlClient } from "./db.js";
import { splitPassages, toVectorLiteral } from "./embed.js";

/** Lowest cosine similarity we accept. Below this, answers must abstain instead of citing a wrong rule. */
export const SIMILARITY_THRESHOLD = 0.3; // tuned with the real bge-m3 model; NOTES records the measured value.
export const SEARCH_LIMIT = 3;
export const PRODUCT_LIMIT = 5;
export const MAX_DOCUMENT_CHARS = 200_000;
export const MAX_PASSAGES_PER_DOC = 500;
export const ABSTAIN_MESSAGE = "The policies don't cover this; say so instead of guessing.";

export const SearchSalesPolicyInput = z.object({ query: z.string().min(1).max(2000).describe("Question in your own words.") }).strict();
export const CitedPassageSchema = z.object({ document_id: z.string(), document: z.string(), line: z.number().int(), content: z.string(), similarity: z.number() }).strict();
export const SearchSalesPolicyOutput = z.object({ passages: z.array(CitedPassageSchema).max(SEARCH_LIMIT), abstained: z.boolean(), message: z.string().optional() }).strict();

export const FindProductsInput = z.object({ query: z.string().min(1).max(2000).describe("Find products by meaning from their descriptions.") }).strict();
export const FindProductsOutput = z.object({ products: z.array(z.object({ product_id: z.string(), name: z.string(), description: z.string().nullable(), similarity: z.number() }).strict()) }).strict();

export const AddPolicyDocumentInput = z.object({
  document_id: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/i),
  title: z.string().min(1).max(300),
  content: z.string().min(1).max(MAX_DOCUMENT_CHARS),
}).strict();
export const AddPolicyDocumentOutput = z.object({ document_id: z.string(), passages: z.number().int(), replaced: z.boolean() }).strict();

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
// Replacing a document deletes its previous passages, so this is destructive even though it is idempotent.
const ADMIN_REPLACE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

function ok(s: Record<string, unknown>, t: string) { return { content: [{ type: "text" as const, text: t }], structuredContent: s }; }
function err(t: string) { return { content: [{ type: "text" as const, text: t }], isError: true as const }; }

// ------------------------------------------------------------------ query helpers ----
export interface CitedPassage { document_id: string; document: string; line: number; content: string; similarity: number }
export interface SearchPolicyResult { passages: CitedPassage[]; abstained: boolean; message?: string }

/**
 * Find the nearest policy passages for ONE company. Call it inside forTenant so app.tenant_id is set.
 * The SQL filters `pp.org_id = $2` AND row-level security enforces the same value again: a query that forgot
 * the filter would still be blocked by the database, and the DB test proves that.
 */
export async function searchPolicyPassages(
  db: SqlClient,
  orgId: string,
  queryVector: number[],
  opts: { limit?: number; threshold?: number } = {},
): Promise<SearchPolicyResult> {
  const limit = Math.min(Math.max(opts.limit ?? SEARCH_LIMIT, 1), SEARCH_LIMIT);
  const threshold = opts.threshold ?? SIMILARITY_THRESHOLD;
  const vec = toVectorLiteral(queryVector);
  const res = await db.query(
    `SELECT pp.document_id, pp.line, pp.content, p.title AS document,
            1 - (pp.embedding <=> $1::vector) AS similarity
       FROM policy_passages pp
       JOIN policy_documents p USING (org_id, document_id)
      WHERE pp.org_id = $2 AND pp.embedding IS NOT NULL
      ORDER BY pp.embedding <=> $1::vector
      LIMIT $3`,
    [vec, orgId, limit],
  );
  const passages = (res.rows as Array<{ document_id: string; line: number; content: string; document: string; similarity: number }>)
    .map((r) => ({
      document_id: r.document_id,
      document: r.document,
      line: Number(r.line),
      content: r.content,
      similarity: Number(r.similarity),
    }))
    .filter((p) => Number.isFinite(p.similarity) && p.similarity >= threshold);
  if (passages.length === 0) return { passages: [], abstained: true, message: ABSTAIN_MESSAGE };
  return { passages, abstained: false };
}

export interface ProductHit { product_id: string; name: string; description: string | null; similarity: number }

/** Find products by meaning from their descriptions, scoped to ONE company. Call inside forTenant. */
export async function findProductsByMeaning(
  db: SqlClient,
  orgId: string,
  queryVector: number[],
  limit: number = PRODUCT_LIMIT,
): Promise<ProductHit[]> {
  const capped = Math.min(Math.max(limit, 1), PRODUCT_LIMIT);
  const vec = toVectorLiteral(queryVector);
  const res = await db.query(
    `SELECT product_id, name, description, 1 - (description_embedding <=> $1::vector) AS similarity
       FROM products
      WHERE org_id = $2 AND description_embedding IS NOT NULL
      ORDER BY description_embedding <=> $1::vector
      LIMIT $3`,
    [vec, orgId, capped],
  );
  return (res.rows as ProductHit[]).map((r) => ({
    product_id: r.product_id,
    name: r.name,
    description: r.description,
    similarity: Number(r.similarity),
  }));
}

export interface EmbeddedPassage { line: number; content: string; embedding: string }

/** Replace one policy document and all its passages in the caller's current transaction. */
export async function replacePolicyDocument(
  db: SqlClient,
  orgId: string,
  input: { documentId: string; title: string; content: string },
  passages: EmbeddedPassage[],
): Promise<{ replaced: boolean }> {
  const existed = await db.query(`SELECT 1 AS ok FROM policy_documents WHERE org_id=$1 AND document_id=$2`, [orgId, input.documentId]);
  // ON DELETE CASCADE removes the previous passages in the same transaction.
  await db.query(`DELETE FROM policy_documents WHERE org_id=$1 AND document_id=$2`, [orgId, input.documentId]);
  await db.query(`INSERT INTO policy_documents (org_id, document_id, title, content, updated_at) VALUES ($1,$2,$3,$4, now())`, [orgId, input.documentId, input.title, input.content]);
  for (const p of passages) {
    await db.query(`INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)`, [orgId, input.documentId, p.line, p.content, p.embedding]);
  }
  return { replaced: existed.rows.length > 0 };
}

// ------------------------------------------------------------------- MCP wiring ----
export type EmbedText = (text: string) => Promise<number[]>;

export function registerVectorTools(
  server: McpServer,
  router: TenantRouter,
  caller: TenantContext,
  embedText: EmbedText,
  adminCheck: (c: TenantContext) => Promise<boolean>,
  opts?: { threshold?: number },
): void {
  const orgId = caller.orgId; // verified token; never input
  // Operator-tunable abstention threshold (e.g. SIMILARITY_THRESHOLD); default SIMILARITY_THRESHOLD.
  // Measured with the real @cf/baai/bge-m3 model, ~0.45 keeps cited answers while still abstaining off-topic;
  // the deterministic offline test embedder works at 0.3. (See NOTES.md.)
  const thresholdOpts = opts?.threshold !== undefined && Number.isFinite(opts.threshold) ? { threshold: opts.threshold } : {};

  server.registerTool("search_sales_policy", {
    title: "Search sales policy",
    description:
      "Read-only: search THIS company's sales-policy documents BY MEANING. Returns up to 3 passages, each CITING document + line + similarity. " +
      "If nothing is close enough, returns abstained:true with a message to say the policies don't cover it. No org/user IDs accepted.",
    inputSchema: SearchSalesPolicyInput, outputSchema: SearchSalesPolicyOutput, annotations: READ_ONLY,
  }, async (args) => {
    try {
      // Embed before opening the transaction: no network call while a pooled Postgres connection is held.
      const queryVec = await embedText(args.query);
      const result = await router.forTenant(caller, async (db) => searchPolicyPassages(db, orgId, queryVec, thresholdOpts));
      if (result.abstained) {
        return ok({ passages: [], abstained: true, message: result.message }, "No passage close enough; abstained.");
      }
      return ok({ passages: result.passages, abstained: false }, `${result.passages.length} cited passage(s).`);
    } catch { return err("Could not search sales policy."); }
  });

  server.registerTool("find_products", {
    title: "Find products by meaning",
    description: "Read-only: find THIS company's products by meaning from their descriptions. Returns product + similarity. No org/user IDs accepted.",
    inputSchema: FindProductsInput, outputSchema: FindProductsOutput, annotations: READ_ONLY,
  }, async (args) => {
    try {
      const queryVec = await embedText(args.query);
      const products = await router.forTenant(caller, async (db) => findProductsByMeaning(db, orgId, queryVec));
      return ok({ products }, `${products.length} product(s).`);
    } catch { return err("Could not find products."); }
  });

  server.registerTool("add_policy_document", {
    title: "Add policy document",
    description:
      "ADMIN ONLY. Add/replace one policy document for THIS company: split into one passage per rule, embed each via Workers AI, store, replacing the previous version, in ONE transaction. " +
      "Clear error for members and for documents that are too large. No org/user IDs accepted.",
    inputSchema: AddPolicyDocumentInput, outputSchema: AddPolicyDocumentOutput, annotations: ADMIN_REPLACE,
  }, async (args) => {
    try {
      if (!(await adminCheck(caller))) return err("FORBIDDEN: admin role required.");
      if (args.content.length > MAX_DOCUMENT_CHARS) return err("document too large.");
      const passages = splitPassages(args.content);
      if (passages.length === 0) return err("no passages found.");
      if (passages.length > MAX_PASSAGES_PER_DOC) return err("too many passages; document too large.");
      // Embed OUTSIDE the write transaction (network call); then replace atomically inside forTenant.
      const embedded = await Promise.all(passages.map(async (p) => ({ ...p, embedding: toVectorLiteral(await embedText(p.content)) })));
      const { replaced } = await router.forTenant(caller, async (db) =>
        replacePolicyDocument(db, orgId, { documentId: args.document_id, title: args.title, content: args.content }, embedded),
      );
      return ok({ document_id: args.document_id, passages: embedded.length, replaced }, `Stored ${embedded.length} passage(s).`);
    } catch { return err("Could not add policy document; no changes were made."); }
  });
}
