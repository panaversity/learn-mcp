/**
 * Step 08: search by meaning, as fixed SQL.
 *
 * Same rule as every earlier step: the model never writes SQL, and the company
 * is always `$1`, taken from the verified token. On top of that every query runs
 * inside `forTenant`, so row-level security (which now covers the passages and
 * their embeddings too) applies the company boundary a second time.
 *
 * The distance operator is pgvector's `<=>`: cosine distance, where 0 is the same
 * direction and 2 is the opposite. Similarity is `1 - distance`, so 1 is a
 * perfect match. `$2::vector` is the question's embedding, sent as text such as
 * `[0.1,0.2,...]` and cast by Postgres, so no vector library is needed in the
 * Worker.
 */

/** Below this cosine similarity the server abstains instead of answering. */
export const SIMILARITY_THRESHOLD = 0.4;

/** A question gets at most this many passages, so a citation stays checkable. */
export const MAX_PASSAGES = 3;

/**
 * Postgres has no vector literal type in a bound parameter, so the embedding is
 * sent as its text form and cast with `$n::vector`.
 */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.map((value) => Number(value.toFixed(6))).join(",")}]`;
}

/** The three nearest passages of the signed-in company, with their citation. */
export const SEARCH_POLICY_SQL = `select p.document_id,
       d.title,
       p.line_no,
       p.content,
       round((1 - (p.embedding <=> $2::vector))::numeric, 4)::float8 as similarity
  from public.policy_passages p
  join public.policy_documents d
    on d.org_id = p.org_id and d.document_id = p.document_id
 where p.org_id = $1
 order by p.embedding <=> $2::vector
 limit $3`;

/** Products whose descriptions are closest to the question, for this company. */
export const SEARCH_PRODUCTS_SQL = `select p.product_id,
       p.name as product,
       c.name as category,
       p.list_price::float8 as list_price,
       p.description,
       round((1 - (p.description_embedding <=> $2::vector))::numeric, 4)::float8 as similarity
  from public.products p
  join public.categories c
    on c.org_id = p.org_id and c.category_id = p.category_id
 where p.org_id = $1
   and p.description_embedding is not null
 order by p.description_embedding <=> $2::vector
 limit $3`;

/** Replacing a document: upsert the header, then rewrite its passages. */
export const UPSERT_POLICY_DOCUMENT_SQL = `insert into public.policy_documents (org_id, document_id, title)
values ($1, $2, $3)
on conflict (org_id, document_id)
do update set title = excluded.title, updated_at = now()
returning document_id,
          title,
          to_char(updated_at, 'YYYY-MM-DD HH24:MI') as updated_at`;

export const DELETE_POLICY_PASSAGES_SQL = `delete from public.policy_passages
 where org_id = $1 and document_id = $2`;

export const INSERT_POLICY_PASSAGE_SQL = `insert into public.policy_passages
       (org_id, document_id, line_no, content, embedding)
values ($1, $2, $3, $4, $5::vector)
returning line_no`;

export const COUNT_POLICY_PASSAGES_SQL = `select
    (select count(*) from public.policy_documents where org_id = $1)::int as documents,
    (select count(*) from public.policy_passages where org_id = $1)::int as passages`;

/** The company's catalogue, so descriptions can be embedded for search. */
export const PRODUCTS_FOR_EMBEDDING_SQL = `select product_id, name
  from public.products
 where org_id = $1
 order by name`;

export const SET_PRODUCT_DESCRIPTION_SQL = `update public.products
   set description = $3,
       description_embedding = $4::vector
 where org_id = $1 and product_id = $2
returning product_id`;
