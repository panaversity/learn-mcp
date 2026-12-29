export type SearchSource = "product_description" | "supplier_terms";

export type SearchHit = {
  source: SearchSource;
  id: string;
  name: string;
  snippet: string;
  score: number;
  citation: string;
  documentId?: string;
  documentTitle?: string;
  lineStart?: number;
  lineEnd?: number;
  sku?: string;
};

export type SearchResult = {
  query: string;
  abstained: boolean;
  reason?: string;
  hits: SearchHit[];
};

export const ABSTAIN_BELOW = 0.45;
export const SEARCH_LIMIT = 5;

export function formatCitation(source: SearchSource, id: string, name: string): string {
  const label = source === "supplier_terms" ? "Supplier terms" : "Product description";
  return `${label}: ${name} (${id})`;
}

export function abstain(query: string, reason: string): SearchResult {
  return { query, abstained: true, reason, hits: [] };
}
