import { describe, expect, it } from "vitest";
import retrieval from "../evals/retrieval.json";
import rlsMigration from "../db/migrations/0004_pgvector.sql?raw";
import searchSource from "../src/search.ts?raw";
import {
  EMBEDDING_DIMENSIONS,
  cosineSimilarity,
  deterministicEmbedding,
} from "../src/embed";
import { splitIntoPassages } from "../src/passages";
import {
  POLICY_LIMITS,
  POLICY_TIERS,
  type PolicyTier,
  policyDocuments,
  productDescriptions,
} from "../src/policies";
import { MAX_PASSAGES, SIMILARITY_THRESHOLD } from "../src/search";

/**
 * Step 08: measuring retrieval, and checking the rules around it.
 *
 * This file is `npm run eval:retrieval`. It runs the fixed question set from
 * `evals/retrieval.json` with the deterministic embedder, so CI needs no network
 * and no database: every question, passage and product description is embedded
 * in memory, the passages are ranked exactly as the SQL ranks them (cosine
 * distance), and the result is compared with the passage a person would expect.
 *
 * Two numbers matter, and both must not drop:
 *   - found in the top three: the expected passage came back in the first three;
 *   - abstain: a question the policies do not answer falls below the threshold.
 *
 * The rest of the file is the static half of tenant isolation for the new
 * tables: passages and their embeddings are under forced row-level security, and
 * every search query takes the company as $1.
 */

type EvalQuestion = {
  id: string;
  company: string;
  tier: PolicyTier;
  question: string;
  expect: { document_id: string; line: number } | "abstain";
};

const evals = retrieval as unknown as {
  threshold: number;
  top: number;
  questions: EvalQuestion[];
};

type IndexedPassage = {
  document_id: string;
  title: string;
  line: number;
  content: string;
  embedding: number[];
};

function indexFor(tier: PolicyTier): IndexedPassage[] {
  return policyDocuments(tier).flatMap((document) =>
    splitIntoPassages(document.content).map((passage) => ({
      document_id: document.document_id,
      title: document.title,
      line: passage.line,
      content: passage.content,
      embedding: deterministicEmbedding(passage.content),
    })),
  );
}

const indexes: Record<PolicyTier, IndexedPassage[]> = {
  standard: indexFor("standard"),
  enterprise: indexFor("enterprise"),
};

/** The same ranking the SQL does: cosine similarity, nearest first. */
function rank(tier: PolicyTier, question: string, top: number) {
  const asked = deterministicEmbedding(question);
  return indexes[tier]
    .map((passage) => ({
      ...passage,
      similarity: cosineSimilarity(asked, passage.embedding),
    }))
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, top);
}

describe("the question set", () => {
  it("has twelve questions, six for each of two companies", () => {
    expect(evals.questions).toHaveLength(12);
    expect(evals.questions.filter((question) => question.company === "A")).toHaveLength(6);
    expect(evals.questions.filter((question) => question.company === "B")).toHaveLength(6);
  });

  it("keeps its threshold the same as the server's", () => {
    // Two thresholds that drift apart would measure something the server does
    // not do.
    expect(evals.threshold).toBe(SIMILARITY_THRESHOLD);
    expect(evals.top).toBe(MAX_PASSAGES);
  });
});

describe("retrieval quality", () => {
  const outcomes = evals.questions.map((question) => {
    const ranked = rank(question.tier, question.question, evals.top);
    const best = ranked[0]?.similarity ?? 0;

    const expected = question.expect;

    if (expected === "abstain") {
      return {
        id: question.id,
        kind: "abstain" as const,
        passed: best < SIMILARITY_THRESHOLD,
        best,
      };
    }

    const position = ranked.findIndex(
      (passage) =>
        passage.document_id === expected.document_id && passage.line === expected.line,
    );

    return {
      id: question.id,
      kind: "answer" as const,
      passed: position >= 0,
      position: position + 1,
      best,
    };
  });

  const answered = outcomes.filter((outcome) => outcome.kind === "answer");
  const abstained = outcomes.filter((outcome) => outcome.kind === "abstain");
  const found = answered.filter((outcome) => outcome.passed).length;
  const refused = abstained.filter((outcome) => outcome.passed).length;

  it("reports the numbers the run measured", () => {
    console.log(
      `retrieval: found in top ${evals.top}: ${found}/${answered.length} (${Math.round(
        (found / answered.length) * 100,
      )}%), correct abstentions: ${refused}/${abstained.length}, threshold ${SIMILARITY_THRESHOLD}`,
    );
    for (const outcome of outcomes) {
      console.log(
        `  ${outcome.id}: ${outcome.passed ? "ok" : "MISS"}${
          outcome.kind === "answer" ? ` at position ${outcome.position}` : " (abstain)"
        }, best similarity ${outcome.best.toFixed(3)}`,
      );
    }
  });

  it("finds the expected passage in the top three for every answerable question", () => {
    expect(answered.filter((outcome) => !outcome.passed).map((outcome) => outcome.id)).toEqual([]);
  });

  it("abstains on every question the policies do not answer", () => {
    expect(abstained.filter((outcome) => !outcome.passed).map((outcome) => outcome.id)).toEqual([]);
  });
});

describe("two companies, two answers", () => {
  it("gives the standard tier a higher first-order discount than the enterprise tier", () => {
    expect(POLICY_LIMITS.standard).toBe("10%");
    expect(POLICY_LIMITS.enterprise).toBe("5%");

    const question = "Can I give a new customer a discount on their first order?";
    const standard = rank("standard", question, 1)[0]!;
    const enterprise = rank("enterprise", question, 1)[0]!;

    expect(standard.document_id).toBe("discounts");
    expect(standard.content).toContain("10%");
    expect(enterprise.content).toContain("5%");
    expect(standard.content).not.toBe(enterprise.content);
  });
});

describe("the catalogue", () => {
  it("finds a product from what it is for, not from its name", () => {
    const descriptions = productDescriptions();
    const asked = deterministicEmbedding("a portable machine that warms a small office when it is cold");

    const best = descriptions
      .map((entry) => ({
        name: entry.name,
        similarity: cosineSimilarity(
          asked,
          deterministicEmbedding(`${entry.name}: ${entry.description}`),
        ),
      }))
      .sort((left, right) => right.similarity - left.similarity)[0]!;

    expect(best.name).toBe("Heater");
    expect(best.similarity).toBeGreaterThan(SIMILARITY_THRESHOLD);
  });

  it("splits a product description into one passage per rule for a policy", () => {
    const [, second] = policyDocuments("standard");
    expect(splitIntoPassages(second!.content)).toHaveLength(5);
  });
});

describe("passages under row-level security", () => {
  const sql = rlsMigration.replace(/\s+/g, " ");

  it("enables pgvector and stores 1,024-dimensional embeddings", () => {
    expect(sql).toContain("create extension if not exists vector;");
    expect(sql).toContain("embedding vector(1024) not null");
    expect(sql).toContain("description_embedding vector(1024)");
    expect(EMBEDDING_DIMENSIONS).toBe(1024);
  });

  it("forces the same policy on passages and documents as on every business table", () => {
    for (const table of ["public.policy_documents", "public.policy_passages"]) {
      expect(sql).toContain(`alter table ${table} enable row level security;`);
      expect(sql).toContain(`alter table ${table} force row level security;`);
      expect(sql).toContain(
        `create policy tenant_isolation on ${table} using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));`,
      );
    }
    expect(sql.match(/create policy /g)?.length).toBe(2);
  });

  it("closes the gaps row-level security does not cover", () => {
    expect(sql).toContain("revoke truncate on public.policy_documents, public.policy_passages from public;");
    expect(sql.toLowerCase()).not.toContain("security definer");
  });

  it("adds a vector index whose operator matches the distance the queries use", () => {
    expect(sql).toContain("using hnsw (embedding vector_cosine_ops)");
    expect(sql).toContain("using hnsw (description_embedding vector_cosine_ops)");
  });
});

describe("search SQL", () => {
  const source = searchSource.replace(/\s+/g, " ");

  it("scopes every search to the company from the token", () => {
    for (const fragment of [
      "where p.org_id = $1 order by p.embedding <=> $2::vector",
      "where p.org_id = $1 and p.description_embedding is not null order by p.description_embedding <=> $2::vector",
    ]) {
      expect(source).toContain(fragment);
    }
  });

  it("compares embeddings with cosine distance, never by text match", () => {
    expect(source).toContain("<=>");
    expect(source).not.toMatch(/\bilike\b/i);
  });

  it("keeps a threshold, so a weak match abstains instead of answering", () => {
    expect(SIMILARITY_THRESHOLD).toBeGreaterThan(0);
    expect(SIMILARITY_THRESHOLD).toBeLessThan(1);
    expect(MAX_PASSAGES).toBe(3);
  });

  it("lets no search take a company or an embedding from the model", () => {
    expect(source).not.toMatch(/org_id = \$[2-9]/);
    expect(formatVector([0.5, 0.25])).toBe("[0.5,0.25]");
  });
});

/** The vector text Postgres casts with `::vector`. */
function formatVector(values: number[]): string {
  return `[${values.map((value) => Number(value.toFixed(6))).join(",")}]`;
}

describe("policy tiers", () => {
  it("offers exactly the two tiers the sample set uses", () => {
    expect([...POLICY_TIERS]).toEqual(["standard", "enterprise"]);
  });
});
