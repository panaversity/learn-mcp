import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../helpers/mcp";
import { loadPolicies, policySet } from "../helpers/policies";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

/**
 * Search by meaning, through /mcp, as two companies (tenant isolation for
 * step 8). Company A has policy set a (15% discount limit), company B has set
 * b (10%) plus a document only B has, with a word no other document uses. The
 * test embedder stands in for bge-m3, so the scores are its own, not bge-m3's.
 */
const ownerUrl = env.TEST_OWNER_DATABASE_URL;
const SLOW = 90_000;
const B_ONLY_DOC = { "b-only": "# Zanzibar orders\nOwner: Sales manager.\n\n1. Zanzibar spice orders ship only on Tuesdays.\n" };

type Passage = { citation: string; document_id: string; title: string; line: number; content: string; similarity: number };
type PolicyResult = { abstained: boolean; passages: Passage[]; message: string; threshold: number };

let a: SignedIn;
let b: SignedIn;
let empty: SignedIn;

const search = async (who: SignedIn, question: string) => {
  const res = await callTool(who.token, "search_sales_policy", { question });
  expect(res.result?.isError, JSON.stringify(res.result)).toBeFalsy();
  return res.result!.structuredContent as PolicyResult;
};

describe.skipIf(!ownerUrl)("search_sales_policy and find_products", () => {
  beforeAll(async () => {
    [a, b, empty] = await Promise.all([signIn("Cedar Co admin"), signIn("Brightline Co admin"), signIn("Empty Co admin")]);
    await Promise.all([seedCompany(ownerUrl, a.orgId), seedCompany(ownerUrl, b.orgId)]);
    await Promise.all([
      loadPolicies(ownerUrl, a.orgId, policySet("a"), { products: true }),
      loadPolicies(ownerUrl, b.orgId, { ...policySet("b"), ...B_ONLY_DOC }, { products: true }),
    ]);
  }, SLOW);

  afterAll(async () => {
    await Promise.all([a, b].map((c) => c && removeCompany(ownerUrl, c.orgId)));
  }, SLOW);

  it("answers the same question with each company's own rule, and cites it", async () => {
    const question = "How much discount can a sales rep give without approval?";
    const [ra, rb] = await Promise.all([search(a, question), search(b, question)]);
    expect(ra.abstained).toBe(false);
    expect(ra.passages[0]).toMatchObject({ citation: "Discounts, line 4", document_id: "discounts", line: 4 });
    expect(ra.passages[0]!.content).toContain("15%");
    expect(rb.passages[0]).toMatchObject({ citation: "Discounts, line 4" });
    expect(rb.passages[0]!.content).toContain("10%");
    expect(ra.passages.length).toBeLessThanOrEqual(3);
  }, SLOW);

  it("never returns another company's passage: A can't find B's document, B can", async () => {
    const question = "Which day do Zanzibar spice orders ship?";
    const rb = await search(b, question);
    expect(rb.passages[0]).toMatchObject({ document_id: "b-only", citation: "Zanzibar orders, line 4" });

    // A asks the same, and a battery of other questions: nothing of B's, ever.
    const bOnlyText = "Zanzibar spice orders ship only on Tuesdays.";
    const aTexts = new Set(Object.values(policySet("a")).flatMap((t) => t.split(/\r?\n/))); // Git on Windows may check the files out with CRLF
    for (const q of [question, "Zanzibar", "spice orders Tuesday shipping", "What is the discount limit?", "Can I return an opened item?", "What are the payment terms?"]) {
      const ra = await search(a, q);
      for (const p of ra.passages) {
        expect(p.document_id, q).not.toBe("b-only");
        expect(p.content, q).not.toContain(bOnlyText);
        expect(aTexts.has(p.content), `${q}: "${p.content}" is not one of A's rules`).toBe(true);
      }
    }
  }, SLOW);

  it("abstains when the policies don't cover the question, with no passages and a clear message", async () => {
    const r = await search(a, "What is the capital of France?");
    expect(r).toMatchObject({ abstained: true, passages: [] });
    expect(r.message).toMatch(/don't cover it/);
  }, SLOW);

  it("abstains, saying so, for a company with no policies loaded", async () => {
    const r = await search(empty, "Can I give a new customer 15% off?");
    expect(r).toMatchObject({ abstained: true, passages: [] });
    expect(r.message).toMatch(/no sales policies loaded/);
  }, SLOW);

  it("finds products by what they are for, only from the caller's catalog, and abstains when nothing fits", async () => {
    const res = await callTool(a.token, "find_products", { need: "something to listen to music without wires", limit: 3 });
    const found = res.result!.structuredContent as { abstained: boolean; products: { name: string; similarity: number }[] };
    expect(found.abstained).toBe(false);
    expect(["Wireless Headphones", "Bluetooth Speaker"]).toContain(found.products[0]!.name);

    const none = await callTool(a.token, "find_products", { need: "fresh salmon fillets for dinner" });
    expect(none.result!.structuredContent).toMatchObject({ abstained: true, products: [] });

    // The empty company has products from no one: nothing to search.
    const emptyRes = await callTool(empty.token, "find_products", { need: "wireless headphones" });
    expect(emptyRes.result!.structuredContent).toMatchObject({ abstained: true, products: [] });
  }, SLOW);

  it("refuses a question that is too short or too long, with a clear error", async () => {
    const short = await callTool(a.token, "search_sales_policy", { question: "?" });
    expect(JSON.stringify(short)).toMatch(/at least 3 characters/);
    const long = await callTool(a.token, "search_sales_policy", { question: "x".repeat(501) });
    expect(JSON.stringify(long)).toMatch(/at most 500 characters/);
  });
});
