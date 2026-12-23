import type { Client } from "pg";
import { THRESHOLDS } from "./thresholds";
import { toPgVector } from "./vectors";

export { THRESHOLDS };

export function thresholdsFor(model: string): { policy: number; product: number } {
  const t = THRESHOLDS[model];
  if (!t) throw new Error(`No search threshold is set for the embeddings model ${model}.`);
  return t;
}

export type PassageHit = { document_id: string; title: string; line: number; content: string; similarity: number };

// The nearest passages of the caller's company, made by the same model.
//   $1 company (from the token)  $2 the question's embedding  $3 model  $4 how many
// ORDER BY the distance itself (not similarity DESC) with a LIMIT: that is the
// only shape a vector index can serve (book lesson 19.13). Row-level security
// already limits the rows to the company forTenant() set; org_id = $1 says it
// again, so the query is right even on its own.
const NEAREST_PASSAGES = `
  select p.document_id, d.title, p.line, p.content,
         (1 - (p.embedding <=> $2::vector))::float8 as similarity
  from policy_passages p
  join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
  where p.org_id = $1 and p.embedding_model = $3
  order by p.embedding <=> $2::vector
  limit $4`;

const PASSAGE_COUNT = `
  select count(*)::int as n from policy_passages p
  where p.org_id = $1 and p.embedding_model = $2`;

/** Runs inside forTenant (read only). Returns the nearest `limit` passages, whatever their similarity, and how many passages the company has for this model. */
export async function nearestPassages(db: Client, orgId: string, vector: number[], model: string, limit: number): Promise<{ hits: PassageHit[]; loaded: number }> {
  const loaded = (await db.query<{ n: number }>(PASSAGE_COUNT, [orgId, model])).rows[0]!.n;
  if (loaded === 0) return { hits: [], loaded };
  const { rows } = await db.query<PassageHit>(NEAREST_PASSAGES, [orgId, toPgVector(vector), model, limit]);
  return { hits: rows, loaded };
}

export type ProductHit = { product_id: number; name: string; category: string; list_price: number; description: string; similarity: number };

// The same search over product descriptions.
const NEAREST_PRODUCTS = `
  select pr.product_id, pr.name, c.name as category, pr.list_price::float8 as list_price, pr.description,
         (1 - (pr.description_embedding <=> $2::vector))::float8 as similarity
  from products pr
  join categories c on c.org_id = pr.org_id and c.category_id = pr.category_id
  where pr.org_id = $1 and pr.description_embedding_model = $3
  order by pr.description_embedding <=> $2::vector
  limit $4`;

export async function nearestProducts(db: Client, orgId: string, vector: number[], model: string, limit: number): Promise<ProductHit[]> {
  return (await db.query<ProductHit>(NEAREST_PRODUCTS, [orgId, toPgVector(vector), model, limit])).rows;
}

/** Rounded for the model to read; the ranking already happened in Postgres. */
export const round3 = (x: number) => Math.round(x * 1000) / 1000;
