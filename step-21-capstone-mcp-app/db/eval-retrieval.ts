// Measures retrieval for real, against the real bge-m3 model and the
// real passages npm run embed loaded. Run from your own machine:
//
//   npm run eval:retrieval
//
// Prints found-in-top-3 and abstention rates - use these to tune
// SIMILARITY_THRESHOLD in src/retrieval.ts, then record the final
// numbers in NOTES.md (the submission checklist asks for them).
// test/retrieval-eval.test.ts is the CI-side regression guard - it runs
// the same evals/retrieval.json, but against the deterministic test
// embedder and with no database at all, so it can run anywhere. This
// script is the only thing that measures real quality.
import { existsSync } from "node:fs";
import { Client } from "pg";
import { embedWithWorkersAi } from "./ai-embed";
import { SIMILARITY_THRESHOLD } from "../src/retrieval";
import evalSet from "../evals/retrieval.json";

if (existsSync(".dev.vars")) {
  process.loadEnvFile(".dev.vars");
}

const databaseUrl = process.env.DATABASE_URL;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
if (!databaseUrl || !accountId || !apiToken) {
  console.error(
    "DATABASE_URL, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must all be set in .dev.vars.",
  );
  process.exit(1);
}

interface EvalItem {
  orgId: string;
  question: string;
  expected: { document: string; line: number } | "abstain";
}

async function topThree(
  client: Client,
  orgId: string,
  questionEmbedding: number[],
): Promise<Array<{ line: number; similarity: number }>> {
  const vector = `[${questionEmbedding.join(",")}]`;
  const result = await client.query<{ line: number; similarity: string }>(
    `select pp.line, 1 - (pp.embedding <=> $2::vector) as similarity
     from supplier_term_passages pp
     where pp.org_id = $1
     order by pp.embedding <=> $2::vector
     limit 3`,
    [orgId, vector],
  );
  return result.rows.map((row) => ({ line: row.line, similarity: Number(row.similarity) }));
}

async function main() {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    let foundCorrect = 0;
    let foundTotal = 0;
    let abstainCorrect = 0;
    let abstainTotal = 0;

    for (const item of evalSet as EvalItem[]) {
      const embedding = await embedWithWorkersAi(accountId!, apiToken!, item.question);
      const top3 = await topThree(client, item.orgId, embedding);
      const expected = item.expected;
      if (expected === "abstain") {
        abstainTotal++;
        const wouldAbstain = top3.every((p) => p.similarity < SIMILARITY_THRESHOLD);
        if (wouldAbstain) abstainCorrect++;
        console.log(
          `${item.orgId} | "${item.question}" | expect abstain | top3 similarities ${top3.map((p) => p.similarity.toFixed(3)).join(", ")} | ${wouldAbstain ? "PASS" : "FAIL"}`,
        );
      } else {
        foundTotal++;
        const found = top3.some((p) => p.line === expected.line);
        if (found) foundCorrect++;
        console.log(
          `${item.orgId} | "${item.question}" | expect line ${expected.line} | top3 ${JSON.stringify(top3)} | ${found ? "PASS" : "FAIL"}`,
        );
      }
    }

    console.log("");
    console.log(`found-in-top-3: ${foundCorrect}/${foundTotal}`);
    console.log(`correct abstentions: ${abstainCorrect}/${abstainTotal}`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
