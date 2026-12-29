import type { Client } from "pg";
import { forTenant } from "./postgres";
import type { InventoryTenant } from "./inventory-queries";
import { ABSTAIN_BELOW, SEARCH_LIMIT, formatCitation, type SearchHit, type SearchResult } from "./search";

type SearchRow = {
  source: "product_description" | "supplier_terms";
  id: string;
  name: string;
  snippet: string;
  score: number;
  document_id?: string | null;
  document_title?: string | null;
  line_start?: number | null;
  line_end?: number | null;
  sku?: string | null;
};

export async function searchInventoryPassages(
  tenant: InventoryTenant,
  connectionString: string,
  query: string,
  embedding: number[]
): Promise<SearchResult> {
  const vector = `[${embedding.join(",")}]`;
  return forTenant(tenant, connectionString, async (client: Client) => {
    const result = await client.query<SearchRow>(
      `WITH product_hits AS (
         SELECT
           'product_description'::text AS source,
           p.product_id AS id,
           p.name AS name,
           left(p.description, 240) AS snippet,
           1 - (p.description_embedding <=> $1::vector) AS score,
           NULL::text AS document_id,
           NULL::text AS document_title,
           NULL::integer AS line_start,
           NULL::integer AS line_end,
           p.sku AS sku
         FROM public.products p
         WHERE p.org_id = $2
           AND p.description_embedding IS NOT NULL
           AND p.description IS NOT NULL
           AND p.description <> ''
       ),
       supplier_hits AS (
         SELECT
           'supplier_terms'::text AS source,
           sp.passage_id AS id,
           s.name AS name,
           left(sp.content, 240) AS snippet,
           1 - (sp.embedding <=> $1::vector) AS score,
           sp.document_id AS document_id,
           sp.document_title AS document_title,
           sp.line_start AS line_start,
           sp.line_end AS line_end,
           NULL::text AS sku
         FROM public.supplier_passages sp
         JOIN public.suppliers s
           ON s.org_id = sp.org_id AND s.supplier_id = sp.supplier_id
         WHERE sp.org_id = $2
           AND sp.embedding IS NOT NULL
       ),
       combined AS (
         SELECT * FROM product_hits
         UNION ALL
         SELECT * FROM supplier_hits
       )
       SELECT
         source,
         id,
         name,
         snippet,
         score::float8 AS score,
         document_id,
         document_title,
         line_start,
         line_end,
         sku
       FROM combined
       ORDER BY score DESC, source ASC, id ASC
       LIMIT $3`,
      [vector, tenant.orgId, SEARCH_LIMIT]
    );

    const hits: SearchHit[] = result.rows
      .map((row) => {
        const base = {
          source: row.source,
          id: row.id,
          name: row.name,
          snippet: row.snippet,
          score: Number(row.score)
        };
        if (row.source === "supplier_terms") {
          const citation = `${formatCitation(row.source, row.id, row.name)} - ${row.document_title}, document ${row.document_id}, line ${row.line_start}`;
          return {
            ...base,
            citation,
            documentId: row.document_id ?? undefined,
            documentTitle: row.document_title ?? undefined,
            lineStart: row.line_start ?? undefined,
            lineEnd: row.line_end ?? undefined
          };
        }
        const citation = `${formatCitation(row.source, row.id, row.name)} - SKU ${row.sku}`;
        return {
          ...base,
          citation,
          sku: row.sku ?? undefined
        };
      })
      .filter((hit) => Number.isFinite(hit.score));

    const best = hits[0];
    if (!best || best.score < ABSTAIN_BELOW) {
      return {
        query,
        abstained: true,
        reason: "No sufficiently relevant company document passage was found.",
        hits: []
      };
    }

    return { query, abstained: false, hits };
  });
}

