import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callConfirmed, callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

/**
 * Step 17: per-USER isolation, over MCP. The cross-tenant suites prove two
 * companies stay apart; this proves two people in the SAME company keep their
 * own per-user state apart (their drafts in the UserState Durable Object, and
 * their list_orders cursors), while sharing the company's data as they should.
 * Against your Neon dev branch; skipped without .env.
 */
const url = env.TEST_OWNER_DATABASE_URL;

type View = { has_draft: boolean; items: { product: string; quantity: number }[] };
const view = async (token: string) => (await callTool(token, "view_draft")).result?.structuredContent as View;

describe.skipIf(!url)("two users in one company", () => {
  let ana: SignedIn;
  let ben: SignedIn;

  beforeAll(async () => {
    ana = await signIn("Ana (admin)");
    await seedCompany(url, ana.orgId);
    ben = await signIn("Ben (member)", { joinOrgId: ana.orgId });
  });

  afterAll(async () => {
    if (ana) await removeCompany(url, ana.orgId);
  });

  it("each is signed in as themselves, in the same company", async () => {
    const me = async (token: string) => (await callTool(token, "get_current_user")).result?.structuredContent as Record<string, unknown>;
    const [a, b] = await Promise.all([me(ana.token), me(ben.token)]);
    expect(JSON.stringify(a)).toContain(ana.userId);
    expect(JSON.stringify(b)).toContain(ben.userId);
    expect(JSON.stringify(b)).not.toContain(ana.userId);
    expect(ben.orgId).toBe(ana.orgId);
  });

  it("see the same company orders (shared data is shared)", async () => {
    const total = async (token: string) => ((await callTool(token, "list_orders", { limit: 1 })).result?.structuredContent as { total_matching: number }).total_matching;
    const [a, b] = await Promise.all([total(ana.token), total(ben.token)]);
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
  });

  it("Ana's draft is invisible to Ben, and Ben can't discard it", async () => {
    await callTool(ana.token, "add_to_draft", { items: [{ product: "Barcode Scanner", quantity: 2 }] });
    expect((await view(ana.token)).has_draft).toBe(true);

    expect(await view(ben.token)).toMatchObject({ has_draft: false, items: [] });
    const cleared = await callConfirmed(ben.token, "clear_draft");
    expect(cleared.result?.structuredContent).toEqual({ cleared: false });

    expect((await view(ana.token)).items).toEqual([{ product: "Barcode Scanner", quantity: 2 }]);
  });

  it("Ben's own draft doesn't touch Ana's", async () => {
    await callTool(ben.token, "add_to_draft", { items: [{ product: "USB-C Cable 1m", quantity: 5 }] });
    expect((await view(ben.token)).items).toEqual([{ product: "USB-C Cable 1m", quantity: 5 }]);
    expect((await view(ana.token)).items).toEqual([{ product: "Barcode Scanner", quantity: 2 }]);
  });

  it("a list_orders cursor made for Ana is refused for Ben, with a recoverable error", async () => {
    const page = (await callTool(ana.token, "list_orders", { limit: 1 })).result?.structuredContent as { next_cursor: string | null };
    expect(page.next_cursor).toBeTruthy();

    const reused = await callTool(ben.token, "list_orders", { limit: 1, cursor: page.next_cursor });
    expect(reused.result?.isError).toBe(true);
    expect(reused.result?.content?.[0]?.text).toMatch(/cursor doesn't belong/);

    const own = await callTool(ana.token, "list_orders", { limit: 1, cursor: page.next_cursor });
    expect(own.result?.isError).toBeFalsy();
  });
});
