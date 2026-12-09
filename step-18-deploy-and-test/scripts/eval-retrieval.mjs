// Measures retrieval with a fixed question set (book lesson 19.16).
//
//   npm run eval:retrieval                  bge-m3 through Workers AI (the measured run)
//   npm run eval:retrieval -- --model=test  the test embedder, no network (what CI runs)
//   add --report to print every question's scores (for choosing the threshold)
//
// Two numbers, from evals/retrieval.json:
//   found in the top three   answerable questions whose expected rule is among
//                            the (up to) three passages the tool would return,
//                            i.e. in the top three AND above the threshold
//   abstained correctly      off-topic questions where nothing clears the threshold
// The run fails (exit code 1) if either is below evals/baseline.json for that
// model, so a change that makes retrieval worse fails the build.
//
// It embeds the shipped policies and the questions in memory and ranks by the
// same cosine similarity pgvector computes (1 - (a <=> b)), with the same
// splitting code and thresholds as the Worker, so it needs no database or
// test company. The search SQL itself is covered by test/retrieval/.
//
// It also compares search by meaning, by words and both merged (hybrid) on the
// product questions in evals/products.json; see NOTES.md for what that showed.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { splitIntoPassages } from "../src/retrieval/passages.ts";
import { TEST_EMBEDDER_MODEL, testEmbed } from "../src/retrieval/test-embedder.ts";
import { THRESHOLDS } from "../src/retrieval/thresholds.ts";
import { BGE_M3, checkVectors } from "../src/retrieval/vectors.ts";

const args = process.argv.slice(2);
const model = args.includes("--model=test") ? TEST_EMBEDDER_MODEL : BGE_M3;
const report = args.includes("--report");
const threshold = THRESHOLDS[model];

const evalSet = JSON.parse(readFileSync("evals/retrieval.json", "utf8"));
const productSet = JSON.parse(readFileSync("evals/products.json", "utf8"));
const baseline = JSON.parse(readFileSync("evals/baseline.json", "utf8"))[model];
const catalog = Object.entries(JSON.parse(readFileSync("data/products.json", "utf8"))).filter(([name]) => !name.startsWith("_"));

// ---------- Embed everything in one go ----------
const passages = {}; // company -> [{ document, line, content }]
for (const [company, folder] of Object.entries(evalSet.companies)) {
  passages[company] = readdirSync(folder)
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) => splitIntoPassages(readFileSync(join(folder, f), "utf8")).passages.map((p) => ({ document: basename(f, ".md"), ...p })));
}
const allPassages = Object.values(passages).flat();
const productQuestions = [...productSet.questions, ...productSet.by_need];
const texts = [
  ...allPassages.map((p) => p.content),
  ...evalSet.questions.map((q) => q.question),
  ...catalog.map(([, description]) => description),
  ...productQuestions.map((q) => q.need),
];
const vectors = model === TEST_EMBEDDER_MODEL ? texts.map(testEmbed) : await embedWithWorkersAi(texts);
checkVectors(vectors, texts.length, model);
let v = 0;
for (const p of allPassages) p.vector = vectors[v++];
for (const q of evalSet.questions) q.vector = vectors[v++];
const products = catalog.map(([name, description]) => ({ name, description, vector: vectors[v++] }));
for (const q of productQuestions) q.vector = vectors[v++];

async function embedWithWorkersAi(all) {
  // getPlatformProxy builds every binding in wrangler.jsonc, and refuses to
  // build a Hyperdrive binding without a local connection string. Only AI is
  // used here, so give them an address that is never connected to.
  for (const binding of ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]) {
    process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  }
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy();
  try {
    const out = [];
    for (let i = 0; i < all.length; i += 100) {
      const result = await proxy.env.AI.run(BGE_M3, { text: all.slice(i, i + 100) });
      out.push(...result.data);
    }
    return out;
  } finally {
    await proxy.dispose();
  }
}

// Cosine similarity, as pgvector computes it: 1 - (a <=> b).
const similarity = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) (dot += a[i] * b[i]), (na += a[i] * a[i]), (nb += b[i] * b[i]);
  return dot / Math.sqrt(na * nb);
};
const r3 = (x) => Math.round(x * 1000) / 1000;

// ---------- Policies: found in the top three, abstained correctly ----------
let found = 0, answerable = 0, abstainedOk = 0, offTopic = 0;
const answerScores = [], offTopicBest = [];
for (const q of evalSet.questions) {
  const ranked = passages[q.company].map((p) => ({ ...p, score: similarity(q.vector, p.vector) })).sort((x, y) => y.score - x.score);
  const returned = ranked.slice(0, 3).filter((p) => p.score >= threshold.policy);
  const best = ranked[0];
  if (q.expect === "abstain") {
    offTopic++;
    const ok = returned.length === 0;
    if (ok) abstainedOk++;
    offTopicBest.push(best.score);
    if (report || !ok) console.log(`${ok ? "ok  " : "FAIL"} [${q.company}] abstain  best ${r3(best.score)} (${best.document}:${best.line})  "${q.question}"`);
  } else {
    answerable++;
    // Some questions are fully answered by either of two neighbouring rules (the limit, and the approval above it).
    const expected = (p) => p.document === q.expect.document && q.expect.lines.includes(p.line);
    const rank = ranked.findIndex(expected);
    const ok = returned.some(expected);
    if (ok) found++;
    answerScores.push(ranked[rank].score);
    if (report || !ok) console.log(`${ok ? "ok  " : "FAIL"} [${q.company}] ${q.expect.document}:${q.expect.lines.join("/")} rank ${rank + 1} score ${r3(ranked[rank].score)}  best ${r3(best.score)} (${best.document}:${best.line})  "${q.question}"`);
  }
}

console.log(`\nModel ${model}, policy threshold ${threshold.policy}`);
console.log(`  found in the top three: ${found}/${answerable}`);
console.log(`  abstained correctly:    ${abstainedOk}/${offTopic}`);
console.log(`  lowest expected-rule score ${r3(Math.min(...answerScores))}, highest off-topic best score ${r3(Math.max(...offTopicBest))}` +
  (Math.min(...answerScores) > Math.max(...offTopicBest) ? ` -> any threshold between them separates the two` : ` -> no threshold separates them`));

// ---------- Products: meaning, words and hybrid ----------
const STOP = new Set("a an and any do for i is it me my of on the to we with have stock all way".split(" "));
const words = (text) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
const byMeaning = (q) => products.map((p) => ({ name: p.name, score: similarity(q.vector, p.vector) })).sort((x, y) => y.score - x.score);
// Search by words: how many of the question's words appear in the name or description (a stand-in for Postgres full-text search).
const byWords = (q) => {
  const qw = new Set(words(q.need));
  return products
    .map((p) => ({ name: p.name, score: words(`${p.name} ${p.description}`).filter((w, i, all) => qw.has(w) && all.indexOf(w) === i).length }))
    .filter((p) => p.score > 0)
    .sort((x, y) => y.score - x.score);
};
// Reciprocal rank fusion (book lesson 19.14): 1 / (60 + place) from each list, summed.
const hybrid = (q) => {
  const scores = new Map();
  for (const list of [byMeaning(q).slice(0, 5), byWords(q).slice(0, 5)]) list.forEach((p, i) => scores.set(p.name, (scores.get(p.name) ?? 0) + 1 / (60 + i + 1)));
  return [...scores].map(([name, score]) => ({ name, score })).sort((x, y) => y.score - x.score);
};
const top1 = (list, expect) => (Array.isArray(expect) ? expect : [expect]).includes(list[0]?.name);
console.log(`\nProducts (first result right), product threshold ${threshold.product}:`);
for (const [label, set] of [["by code or spec", productSet.questions], ["by need", productSet.by_need]]) {
  const m = set.filter((q) => top1(byMeaning(q), q.expect) && byMeaning(q)[0].score >= threshold.product).length;
  const w = set.filter((q) => top1(byWords(q), q.expect)).length;
  const h = set.filter((q) => top1(hybrid(q), q.expect)).length;
  console.log(`  ${label.padEnd(16)} meaning ${m}/${set.length}   words ${w}/${set.length}   hybrid ${h}/${set.length}`);
  if (report) for (const q of set) console.log(`    "${q.need}": meaning ${byMeaning(q)[0].name} (${r3(byMeaning(q)[0].score)}), words ${byWords(q)[0]?.name ?? "-"}, hybrid ${hybrid(q)[0].name}`);
}

// ---------- The gate ----------
if (!baseline) {
  console.error(`\nNo baseline for ${model} in evals/baseline.json.`);
  process.exit(1);
}
const drops = [];
if (found < baseline.found_in_top_3) drops.push(`found in the top three dropped to ${found} (baseline ${baseline.found_in_top_3})`);
if (abstainedOk < baseline.abstained_correctly) drops.push(`abstained correctly dropped to ${abstainedOk} (baseline ${baseline.abstained_correctly})`);
if (drops.length) {
  console.error(`\nRetrieval got worse: ${drops.join("; ")}.`);
  process.exit(1);
}
console.log(`\nAt or above the baseline (${baseline.found_in_top_3}/${answerable} found, ${baseline.abstained_correctly}/${offTopic} abstained).`);
