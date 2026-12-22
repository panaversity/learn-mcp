import { withTransaction } from "../src/postgres.ts";

const EMBED_MODEL = "@cf/baai/bge-m3";
const EXPECTED_DIMENSIONS = 1024;

// Deterministic test embedder for CI/tests (no network). Same text => same vector.
// Token-hash bag-of-words so similar texts overlap (stable, comparable).
function getTestEmbedding(text: string): number[] {
  const v = new Array<number>(EXPECTED_DIMENSIONS).fill(0);
  const stop = new Set(["what","s","the","do","you","i","can","a","we","our","for","on","all","are","how","to","of","is","it","give","me"]);
  const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t && !stop.has(t));
  for (const t of tokens) {
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
    const idx = Math.abs(h) % EXPECTED_DIMENSIONS;
    v[idx] += 1;
    v[(idx + 13) % EXPECTED_DIMENSIONS] += 0.5;
    v[(idx + 71) % EXPECTED_DIMENSIONS] += 0.25;
  }

  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

async function embedText(text: string): Promise<number[]> {
  if (process.env.TEST_EMBEDDER === "true") {
    return getTestEmbedding(text);
  }

  const token = process.env.WORKERS_AI_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) {
    throw new Error("Set TEST_EMBEDDER=true for CI, or set WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for real embeddings.");
  }

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBED_MODEL}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text })
    }
  );

  if (!response.ok) {
    // The API body can echo request details; the status is enough to diagnose.
    throw new Error(`Embedding API failed with status ${response.status}`);
  }

  const json = (await response.json()) as any;
  const r = json.result;
  const vector: number[] | undefined = Array.isArray(r) ? r : r?.data?.[0] ?? r?.shape;
  if (!Array.isArray(vector) || vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(`Invalid embedding response (expected ${EXPECTED_DIMENSIONS} dims)`);
  }
  return vector;
}

function validateVector(vector: number[]): asserts vector is number[] {
  if (vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(
      `Embedding vector has ${vector.length} dimensions, expected ${EXPECTED_DIMENSIONS}. ` +
      `The question and passages must use the same embedding model (${EMBED_MODEL}, ${EXPECTED_DIMENSIONS} dimensions). Set TEST_EMBEDDER=true for deterministic test vectors.`
    );
  }
}

// Short sales policies for two companies
// Company A (org_abc): higher discount limit (20%)
// Company B (org_def): lower discount limit (10%)

const COMPANY_A_POLICIES = [
  { document: "discounts", line: 1, rule: "Maximum 20% discount on orders over $500" },
  { document: "discounts", line: 2, rule: "No discount on clearance items" },
  { document: "returns", line: 1, rule: "30-day return window for unopened items" },
  { document: "returns", line: 2, rule: "Store credit for opened items within 14 days" },
  { document: "credit", line: 1, rule: "Net 30 payment terms for approved customers" },
];

const COMPANY_B_POLICIES = [
  { document: "discounts", line: 1, rule: "Maximum 10% discount on all orders" },
  { document: "discounts", line: 2, rule: "No discount on bulk orders over 10 units" },
  { document: "returns", line: 1, rule: "15-day return window for all items" },
  { document: "returns", line: 2, rule: "Restocking fee of 15% for returned goods" },
  { document: "credit", line: 1, rule: "Net 15 payment terms for all customers" },
];

interface PolicyRule {
  document: string;
  line: number;
  rule: string;
}

export async function embedPolicies(
  policies: PolicyRule[],
  companyId: string
): Promise<{ document_id: string; line: number; content: string; embedding: number[] }[]> {
  const results: Array<{ document_id: string; line: number; content: string; embedding: number[] }> = [];

  for (const rule of policies) {
    const embedding = await embedText(rule.rule);
    validateVector(embedding);

    results.push({
      document_id: rule.document,
      line: rule.line,
      content: rule.rule,
      embedding
    });
  }

  return results;
}

export async function runEmbedScript(
  companies: { id: string; policies: PolicyRule[] }[],
  databaseUrl: string
): Promise<void> {
  for (const company of companies) {
    console.log(`Embedding policies for company ${company.id}...`);

    const embedded = await embedPolicies(company.policies, company.id);

    await withTransaction(databaseUrl, async (client) => {
      // Insert policy passages
      for (const passage of embedded) {
        await client.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [company.id, passage.document_id, passage.line, passage.content, JSON.stringify(passage.embedding)]
        );
      }
    });

    console.log(`Loaded ${embedded.length} passages for company ${company.id}`);
  }

  console.log("Embed script complete. All policies embedded and loaded.");
}

const main = async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL not set in environment");
    process.exit(1);
  }

  const companies = [
    {
      id: "org_abc",
      policies: COMPANY_A_POLICIES
    },
    {
      id: "org_def",
      policies: COMPANY_B_POLICIES
    }
  ];

  try {
    await runEmbedScript(companies, databaseUrl);
  } catch (error) {
    console.error("Embed script failed:", error instanceof Error ? error.message : "UnknownError");
    process.exit(1);
  }
};

main();
