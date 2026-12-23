import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { callConfirmed, callTool } from "./helpers/mcp";
import { removeCompany, seedCompany } from "./helpers/seed";
import { signIn, type SignedIn } from "./helpers/sign-in";

// Step 11: the draft order tools through /mcp, as Claude or ChatGPT would call
// them, against your Neon dev branch. Without .env they are skipped.
const url = env.TEST_OWNER_DATABASE_URL;

let rep: SignedIn;
let other: SignedIn;

type View = { has_draft: boolean; customer: string | null; order_date: string | null; items: { product: string; quantity: number }[] };
type Order = { order_number: string; customer_email: string; items: { product: string; quantity: number; unit_price: number }[]; total: number; already_submitted: boolean };
const view = async (token: string) => (await callTool(token, "view_draft")).result?.structuredContent as View;

describe.skipIf(!url)("draft order tools", () => {
  beforeAll(async () => {
    [rep, other] = await Promise.all([signIn("Draft Co rep"), signIn("Other Co rep")]);
    await seedCompany(url, rep.orgId);
  });

  afterAll(async () => {
    if (rep) await removeCompany(url, rep.orgId);
  });

  it("builds a draft over several calls, with the catalog's names and the customer's email", async () => {
    expect((await view(rep.token)).has_draft).toBe(false);

    await callTool(rep.token, "add_to_draft", { items: [{ product: "barcode scanner", quantity: 2 }] });
    await callTool(rep.token, "add_to_draft", { customer: "Harbor Street Mart" });
    // "Make that 3, and add 10 cables": quantities are totals, not additions.
    const res = await callTool(rep.token, "add_to_draft", { items: [{ product: "Barcode Scanner", quantity: 3 }, { product: "USB-C Cable 1m", quantity: 10 }] });
    expect(res.result?.isError).toBeFalsy();

    expect(await view(rep.token)).toMatchObject({
      has_draft: true,
      customer: "buying@harborstreetmart.example",
      items: [
        { product: "Barcode Scanner", quantity: 3 },
        { product: "USB-C Cable 1m", quantity: 10 },
      ],
    });
  });

  it("refuses unknown names at once, and leaves the draft unchanged", async () => {
    const before = await view(rep.token);
    const bad = await callTool(rep.token, "add_to_draft", { items: [{ product: "Flux Capacitor", quantity: 1 }] });
    expect(bad.result?.isError).toBe(true);
    expect(JSON.stringify(bad.result?.content)).toMatch(/No product named .*Flux Capacitor/);
    expect(await view(rep.token)).toEqual(before);
  });

  it("keeps one user's draft away from a user in another company", async () => {
    expect((await view(other.token)).has_draft).toBe(false);
    // The other company has none of these customers or products.
    const res = await callTool(other.token, "add_to_draft", { customer: "Harbor Street Mart" });
    expect(res.result?.isError).toBe(true);
  });

  it("submits the draft once, at list prices, then clears it", async () => {
    const res = await callTool(rep.token, "submit_draft");
    expect(res.result?.isError).toBeFalsy();
    const order = res.result?.structuredContent as Order;
    expect(order.order_number).toMatch(/^SO-\d{5}$/);
    expect(order.already_submitted).toBe(false);
    expect(order.items.map((i) => [i.product, i.quantity])).toEqual([["Barcode Scanner", 3], ["USB-C Cable 1m", 10]]);
    expect((await view(rep.token)).has_draft).toBe(false);

    const { rows } = await withDb(url, (db) => db.query("select draft_id from orders where org_id = $1 and order_number = $2", [rep.orgId, order.order_number]));
    expect(rows[0]!.draft_id).toMatch(/^[0-9a-f-]{36}$/);

    // Nothing left to submit.
    const again = await callTool(rep.token, "submit_draft");
    expect(again.result?.isError).toBe(true);
  });

  it("returns the saved order, not a second one, if a draft is submitted again", async () => {
    await callTool(rep.token, "add_to_draft", { customer: "Harbor Street Mart", items: [{ product: "Phone Case", quantity: 1 }] });
    const first = (await callTool(rep.token, "submit_draft")).result?.structuredContent as Order;

    // As if clearing the draft had failed after the order was saved: put the
    // same draft (same draft_id) back, then submit again.
    const { rows: [saved] } = await withDb(url, (db) => db.query("select draft_id from orders where org_id = $1 and order_number = $2", [rep.orgId, first.order_number]));
    const { userStateFor } = await import("../src/state");
    const { runInDurableObject } = await import("cloudflare:test");
    await runInDurableObject(userStateFor(rep), (_i, state) =>
      state.storage.kv.put("draft", { draftId: saved.draft_id, customer: first.customer_email, orderDate: null, lines: [{ product: "Phone Case", quantity: 1 }], createdAt: Date.now(), updatedAt: Date.now() }),
    );

    const second = (await callTool(rep.token, "submit_draft")).result?.structuredContent as Order;
    expect(second.order_number).toBe(first.order_number);
    expect(second.already_submitted).toBe(true);
    const { rows: [{ count }] } = await withDb(url, (db) => db.query("select count(*)::int as count from orders where org_id = $1 and draft_id = $2", [rep.orgId, saved.draft_id]));
    expect(count).toBe(1);
  });

  it("keeps the draft when the submit fails, and needs a customer", async () => {
    await callTool(rep.token, "add_to_draft", { items: [{ product: "Phone Case", quantity: 2 }] });
    const res = await callTool(rep.token, "submit_draft");
    expect(res.result?.isError).toBe(true);
    expect(JSON.stringify(res.result?.content)).toMatch(/no customer/);
    expect((await view(rep.token)).items).toEqual([{ product: "Phone Case", quantity: 2 }]);
  });

  it("clear_draft throws the draft away", async () => {
    const res = await callConfirmed(rep.token, "clear_draft");
    expect(res.result?.structuredContent).toEqual({ cleared: true });
    expect((await view(rep.token)).has_draft).toBe(false);
  });
});
