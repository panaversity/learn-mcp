import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { callConfirmed, callTool } from "../helpers/mcp";
import { removeCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

const ownerUrl = env.TEST_OWNER_DATABASE_URL;
const SLOW = 90_000;

const V1 = "# Cold storage\nOwner: Operations lead.\n\n1. Chilled goods ship in insulated boxes with ice packs.\n2. Frozen goods ship only Monday to Wednesday.\n";
const V2 = "# Cold storage\nOwner: Operations lead.\n\n1. Chilled goods ship in insulated boxes with gel packs.\n";

let admin: SignedIn;
let member: SignedIn;
let other: SignedIn;

/** The company's passages for a document, counted by the owner (the ground truth). */
const passagesOf = (orgId: string, documentId: string) =>
  withDb(ownerUrl, async (db) => (await db.query<{ line: number; content: string }>("select line, content from policy_passages where org_id = $1 and document_id = $2 order by line", [orgId, documentId])).rows);

describe.skipIf(!ownerUrl)("add_policy_document", () => {
  beforeAll(async () => {
    admin = await signIn("Cold Co admin");
    [member, other] = await Promise.all([signIn("Cold Co member", { joinOrgId: admin.orgId }), signIn("Other Co admin")]);
  }, SLOW);

  afterAll(async () => {
    await Promise.all([admin, other].map((c) => c && removeCompany(ownerUrl, c.orgId)));
  }, SLOW);

  it("lets an admin add a document, one passage per rule, and then search it with a citation", async () => {
    const res = await callTool(admin.token, "add_policy_document", { document_id: "cold-storage", content: V1 });
    expect(res.result?.structuredContent).toEqual({ document_id: "cold-storage", title: "Cold storage", version: 1, replaced: false, passages: 2 });
    expect(await passagesOf(admin.orgId, "cold-storage")).toEqual([
      { line: 4, content: "1. Chilled goods ship in insulated boxes with ice packs." },
      { line: 5, content: "2. Frozen goods ship only Monday to Wednesday." },
    ]);
    const found = await callTool(admin.token, "search_sales_policy", { question: "Which days do frozen goods ship?" });
    expect((found.result?.structuredContent as { passages: { citation: string }[] }).passages[0]?.citation).toBe("Cold storage, line 5");
  }, SLOW);

  it("replaces the previous version completely, in one go", async () => {
    const res = await callConfirmed(admin.token, "add_policy_document", { document_id: "cold-storage", content: V2 });
    expect(res.result?.structuredContent).toMatchObject({ version: 2, replaced: true, passages: 1 });
    expect(await passagesOf(admin.orgId, "cold-storage")).toEqual([{ line: 4, content: "1. Chilled goods ship in insulated boxes with gel packs." }]);
  }, SLOW);

  it("refuses members, and saves nothing", async () => {
    const res = await callTool(member.token, "add_policy_document", { document_id: "member-doc", content: V1 });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toMatch(/Forbidden \(403\).*only admins/);
    expect(await passagesOf(admin.orgId, "member-doc")).toEqual([]);
  }, SLOW);

  it("refuses documents that are too large, have too many rules, or have no rules, with a clear error", async () => {
    const tooLong = await callTool(admin.token, "add_policy_document", { document_id: "big", content: "# Big\n" + "x".repeat(20_001) });
    expect(JSON.stringify(tooLong)).toMatch(/too large: at most 20,000 characters/);
    const manyRules = "# Many\n" + Array.from({ length: 101 }, (_, i) => `${i + 1}. Rule ${i + 1}.`).join("\n");
    const many = await callTool(admin.token, "add_policy_document", { document_id: "many", content: manyRules });
    expect(many.result?.content?.[0]?.text).toMatch(/101 rules; the limit is 100.*Nothing was saved/);
    const noRules = await callTool(admin.token, "add_policy_document", { document_id: "prose", content: "# Prose\nJust a paragraph." });
    expect(noRules.result?.content?.[0]?.text).toMatch(/no numbered rules.*Nothing was saved/);
    const badId = await callTool(admin.token, "add_policy_document", { document_id: "Bad Id!", content: V1 });
    expect(JSON.stringify(badId)).toMatch(/lowercase letters, digits and dashes/);
    for (const id of ["big", "many", "prose"]) expect(await passagesOf(admin.orgId, id)).toEqual([]);
  }, SLOW);

  it("writes only into the caller's company: another company with the same document id is untouched", async () => {
    await callTool(other.token, "add_policy_document", { document_id: "cold-storage", content: V1 });
    expect(await passagesOf(admin.orgId, "cold-storage")).toHaveLength(1); // still the admin's V2
    expect(await passagesOf(other.orgId, "cold-storage")).toHaveLength(2);
  }, SLOW);
});
