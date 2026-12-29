import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { forTenant } from "../src/postgres.ts";
import { embedTexts, getTestEmbedding } from "../src/embedding.ts";

const ABSTAIN_BELOW = 0.45;

const questionsPath = path.resolve(dirname(fileURLToPath(import.meta.url)), "evals", "retrieval-questions.json");

type Expected = {
  shouldAbstain: boolean;
  source?: "product_description" | "supplier_terms";
  citationContains?: string;
  lineStart?: number;
  forbiddenContains?: string;
};
type Question = { id: string; company: string; query: string; expected: Expected };

type HitRow = {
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

const COMPANY_DOC_IDS: Record<string, Set<string>> = {
  "stockroom-demo-a": new Set(["doc-acme-supply-contract", "doc-acme-return-policy", "doc-acme-catalog"]),
  "stockroom-demo-b": new Set(["doc-north-supply-contract", "doc-north-return-policy", "doc-north-catalog"])
};
const COMPANY_PRODUCT_IDS: Record<string, Set<string>> = {
  "stockroom-demo-a": new Set(["prod-a1", "prod-a2"]),
  "stockroom-demo-b": new Set(["prod-b1", "prod-b2"])
};

function citationOf(row: HitRow): string {
  if (row.source === "supplier_terms") {
    return `Supplier terms: ${row.name} (${row.id}) � ${row.document_title}, document ${row.document_id}, line ${row.line_start}`;
  }
  let citation = `Product description: ${row.name} (${row.id})`;
  if (row.sku) {
    citation += ` � SKU ${row.sku}`;
  }
  return citation;
}

function rowBelongsToOrg(row: HitRow, company: string): boolean {
  if (row.source === "supplier_terms") {
    return COMPANY_DOC_IDS[company].has(row.document_id ?? "");
  }
  return COMPANY_PRODUCT_IDS[company].has(row.id);
}

function embedQuery(query: string): Promise<number[]> {
  if (typeof process !== "undefined" && process.env.TEST_EMBEDDER === "true") {
    return Promise.resolve(getTestEmbedding(query));
  }
  if (process.env.WORKERS_AI_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID) {
    return embedTexts([query], {
      apiToken: process.env.WORKERS_AI_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID
    }).then((vectors) => vectors[0]);
  }
  return Promise.resolve(getTestEmbedding(query));
}

async function searchCompany(company: string, vector: number[], databaseUrl: string): Promise<HitRow[]> {
  const vectorLiteral = `[${vector.join(",")}]`;
  return forTenant({ orgId: company }, databaseUrl, async (client) => {
    const result = await client.query<HitRow>(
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
      [vectorLiteral, company, 5]
    );
    return result.rows;
  });
}

function checkQuestion(question: Question, rows: HitRow[]): { pass: boolean; message: string } {
  const expected = question.expected;
  const best = rows[0];
  const abstained = !best || best.score < ABSTAIN_BELOW;
  for (const row of rows) {
    if (!rowBelongsToOrg(row, question.company)) {
      return { pass: false, message: "cross-company leak: a hit belongs to another company" };
    }
  }
  if (expected.forbiddenContains) {
    for (const row of rows) {
      if (citationOf(row).includes(expected.forbiddenContains!) || row.snippet.includes(expected.forbiddenContains!)) {
        return { pass: false, message: `forbiddenContains found: ${expected.forbiddenContains}` };
      }
    }
  }
  if (expected.shouldAbstain) {
    if (!abstained) {
      return { pass: false, message: "expected abstention but the top hit has score >= 0.45" };
    }
    return { pass: true, message: "abstained" };
  }
  if (abstained || !best) {
    return { pass: false, message: "expected an answer but the best score is below 0.45" };
  }
  if (best.source !== expected.source) {
    return { pass: false, message: `top source is ${best.source}, expected ${expected.source}` };
  }
  if (expected.citationContains && !citationOf(best).includes(expected.citationContains)) {
    return { pass: false, message: `top citation does not contain ${expected.citationContains}: ${citationOf(best)}` };
  }
  if (expected.lineStart !== undefined && best.line_start !== expected.lineStart) {
    return { pass: false, message: `top line_start is ${best.line_start}, expected ${expected.lineStart}` };
  }
  return { pass: true, message: "cited" };
}

async function main(): Promise<void> {
  const raw = readFileSync(questionsPath, "utf8");
  const questions = JSON.parse(raw) as Question[];
  const databaseUrl = process.env.DATABASE_URL ?? process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
  if (!databaseUrl) {
    throw new Error("Set DATABASE_URL (or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) in the environment.");
  }
  let pass = 0;
  let fail = 0;
  let leaks = 0;
  for (const question of questions) {
    const vector = await embedQuery(question.query);
    const rows = await searchCompany(question.company, vector, databaseUrl);
    for (const row of rows) {
      if (!rowBelongsToOrg(row, question.company)) {
        leaks += 1;
      }
    }
    const result = checkQuestion(question, rows);
    console.log(`${result.pass ? "PASS" : "FAIL"} ${question.id}: ${result.message}`);
    if (result.pass) {
      pass += 1;
    } else {
      fail += 1;
    }
  }
  console.log(`accuracy: ${pass}/${questions.length} (${((100 * pass) / questions.length).toFixed(1)}%), failures: ${fail}, cross-company leaks: ${leaks}`);
  if (fail > 0 || leaks > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("eval-retrieval failed:", error instanceof Error ? error.message : "UnknownError");
  process.exitCode = 1;
});
