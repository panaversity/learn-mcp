import type { Client } from "pg";

// Tuned against the real bge-m3 model and the real eval question set
// (see evals/retrieval.json and NOTES.md): 0.5 scored 10/10 on
// found-in-top-3 but only 1/2 on abstention (an off-topic question's
// top match scored 0.537, just above the old threshold). 0.55 sits
// between that and the lowest similarity any genuinely correct match
// scored (0.675), so it fixes the one wrong abstention without
// filtering out any real answer.
export const SIMILARITY_THRESHOLD = 0.55;

function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}

// Plain JS cosine similarity, matching pgvector's own `1 - (a <=> b)` -
// used by the eval question set (test/retrieval-eval.test.ts) to score
// retrieval without a database at all, so that check runs anywhere,
// including a sandbox with no Postgres access.
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// Kept small enough that a document's passages stay cheap to embed on
// every add_supplier_term_document call (one Workers AI request per line) and
// cheap for a model to cite from afterward - a 500-line "document"
// would be a sign something wasn't actually split into rules.
export const MAX_SUPPLIER_TERM_DOCUMENT_LINES = 200;

export class SupplierTermDocumentTooLargeError extends Error {}

// One passage per rule, the same convention db/embed.ts's demo
// documents use: one line, one rule, one citation target. Blank lines
// (paragraph breaks) are dropped rather than stored as empty passages.
export function splitIntoPassages(content: string): string[] {
  return content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export interface SupplierTermDocumentResult {
  documentId: string;
  name: string;
  version: number;
  passageCount: number;
}

// Called inside forTenant - no transaction handling of its own, same as
// createOrder. Replaces the document atomically: if embedding a later
// line throws, the whole call rolls back (forTenant's catch does that),
// so a document is never left with half its old passages and half new
// ones, or a version bump with no matching passages at all.
export async function replaceSupplierTermDocument(
  client: Client,
  orgId: string,
  name: string,
  lines: string[],
  embedLine: (text: string) => Promise<number[]>,
): Promise<SupplierTermDocumentResult> {
  if (lines.length === 0) {
    throw new Error("A supplier terms document must have at least one line.");
  }
  if (lines.length > MAX_SUPPLIER_TERM_DOCUMENT_LINES) {
    throw new SupplierTermDocumentTooLargeError(
      `This document has ${lines.length} lines; the limit is ${MAX_SUPPLIER_TERM_DOCUMENT_LINES}. Split it into smaller documents.`,
    );
  }

  const existing = await client.query<{ document_id: string; version: number }>(
    "select document_id, version from supplier_term_documents where org_id = $1 and name = $2",
    [orgId, name],
  );
  let documentId: string;
  let version: number;
  if (existing.rows[0]) {
    documentId = existing.rows[0].document_id;
    version = existing.rows[0].version + 1;
    await client.query("delete from supplier_term_passages where org_id = $1 and document_id = $2", [orgId, documentId]);
    await client.query("update supplier_term_documents set version = $1 where org_id = $2 and document_id = $3", [
      version,
      orgId,
      documentId,
    ]);
  } else {
    version = 1;
    const inserted = await client.query<{ document_id: string }>(
      "insert into supplier_term_documents (org_id, name) values ($1, $2) returning document_id",
      [orgId, name],
    );
    documentId = inserted.rows[0]!.document_id;
  }

  for (let i = 0; i < lines.length; i++) {
    const embedding = await embedLine(lines[i]!);
    await client.query(
      "insert into supplier_term_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5)",
      [orgId, documentId, i + 1, lines[i], toVectorLiteral(embedding)],
    );
  }

  return { documentId, name, version, passageCount: lines.length };
}

export interface SupplierTermPassage {
  document: string;
  line: number;
  content: string;
  similarity: number;
}

export interface SupplierTermSearchResult {
  passages: SupplierTermPassage[];
  abstained: boolean;
}

// Called inside forTenant, so the caller's org_id is the only one row-
// level security lets this query see at all - the explicit org_id
// filter below is a second, independent check on top of that, the same
// belt-and-suspenders pattern every other tool's SQL already uses
// Always asks Postgres for the nearest three, then
// drops any below the threshold in application code (computing a
// similarity alias in the WHERE clause itself needs a subquery, and
// three rows is cheap either way) - below the threshold, every one of
// them gets dropped and the search abstains.
export async function searchSupplierTerms(
  client: Client,
  orgId: string,
  questionEmbedding: number[],
): Promise<SupplierTermSearchResult> {
  const vector = toVectorLiteral(questionEmbedding);
  const result = await client.query<{ document: string; line: number; content: string; similarity: string }>(
    `select pd.name as document, pp.line, pp.content,
            1 - (pp.embedding <=> $2::vector) as similarity
     from supplier_term_passages pp
     join supplier_term_documents pd on pd.org_id = pp.org_id and pd.document_id = pp.document_id
     where pp.org_id = $1
     order by pp.embedding <=> $2::vector
     limit 3`,
    [orgId, vector],
  );
  const passages = result.rows
    .map((row) => ({ ...row, similarity: Number(row.similarity) }))
    .filter((row) => row.similarity >= SIMILARITY_THRESHOLD);
  return { passages, abstained: passages.length === 0 };
}

export interface ProductMatch {
  name: string;
  description: string;
  similarity: number;
}

export async function findProducts(
  client: Client,
  orgId: string,
  questionEmbedding: number[],
  limit = 5,
): Promise<ProductMatch[]> {
  const vector = toVectorLiteral(questionEmbedding);
  const result = await client.query<{ name: string; description: string; similarity: string }>(
    `select name, description,
            1 - (description_embedding <=> $2::vector) as similarity
     from products
     where org_id = $1 and description_embedding is not null
     order by description_embedding <=> $2::vector
     limit $3`,
    [orgId, vector, limit],
  );
  return result.rows.map((row) => ({ ...row, similarity: Number(row.similarity) }));
}
