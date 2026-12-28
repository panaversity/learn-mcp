import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userStateFor } from "../../src/state";
import { MAX_DRAFT_LINES } from "../../src/state/user-state";

// Step 11: the draft order inside UserState, called directly (no token, no
// database). Each test uses its own user, so its own object and storage.
let n = 0;
const fresh = () => userStateFor({ orgId: "orgDraftTest", userId: `user${++n}` });

describe("UserState draft", () => {
  it("starts with no draft, and creates one on the first change", async () => {
    const s = fresh();
    expect(await s.getDraft()).toBeNull();
    const r = await s.updateDraft({ customer: "buying@example.com", lines: [{ product: "Phone Case", quantity: 3 }] });
    expect(r.ok).toBe(true);
    const draft = await s.getDraft();
    expect(draft).toMatchObject({ customer: "buying@example.com", orderDate: null, lines: [{ product: "Phone Case", quantity: 3 }] });
    expect(draft!.draftId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("sets quantities instead of adding them, so a retried call changes nothing", async () => {
    const s = fresh();
    const change = { lines: [{ product: "Phone Case", quantity: 5 }] };
    await s.updateDraft(change);
    await s.updateDraft(change);
    expect((await s.getDraft())!.lines).toEqual([{ product: "Phone Case", quantity: 5 }]);
  });

  it("changes, removes (quantity 0) and keeps other lines and fields", async () => {
    const s = fresh();
    await s.updateDraft({ customer: "a@example.com", orderDate: "2026-12-01", lines: [{ product: "Phone Case", quantity: 1 }, { product: "Barcode Scanner", quantity: 2 }] });
    await s.updateDraft({ lines: [{ product: "phone case", quantity: 0 }, { product: "Barcode Scanner", quantity: 4 }] });
    expect(await s.getDraft()).toMatchObject({ customer: "a@example.com", orderDate: "2026-12-01", lines: [{ product: "Barcode Scanner", quantity: 4 }] });
  });

  it("refuses to grow past the line limit, and keeps the draft as it was", async () => {
    const s = fresh();
    const many = Array.from({ length: MAX_DRAFT_LINES }, (_, i) => ({ product: `Product ${i}`, quantity: 1 }));
    expect((await s.updateDraft({ lines: many })).ok).toBe(true);
    expect(await s.updateDraft({ lines: [{ product: "One too many", quantity: 1 }] })).toEqual({ ok: false, reason: "too_large" });
    expect((await s.getDraft())!.lines).toHaveLength(MAX_DRAFT_LINES);
  });

  it("clears the draft, and says whether there was one", async () => {
    const s = fresh();
    await s.updateDraft({ lines: [{ product: "Phone Case", quantity: 1 }] });
    expect(await s.clearDraft()).toEqual({ ok: true, cleared: true });
    expect(await s.clearDraft()).toEqual({ ok: true, cleared: false });
    expect(await s.getDraft()).toBeNull();
  });
});

describe("UserState submit lock", () => {
  it("won't begin a submit of an empty draft", async () => {
    const s = fresh();
    expect(await s.beginSubmit()).toEqual({ ok: false, reason: "empty" });
  });

  it("lets only one submit hold the draft, and blocks changes meanwhile", async () => {
    const s = fresh();
    await s.updateDraft({ lines: [{ product: "Phone Case", quantity: 1 }] });
    // Two submits at the same moment: the object runs them one at a time.
    const [first, second] = await Promise.all([s.beginSubmit(), s.beginSubmit()]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    expect([first, second].find((r) => !r.ok)).toEqual({ ok: false, reason: "busy" });
    expect(await s.updateDraft({ lines: [{ product: "Phone Case", quantity: 9 }] })).toEqual({ ok: false, reason: "busy" });
    expect(await s.clearDraft()).toEqual({ ok: false, reason: "busy" });
  });

  it("clears the draft when the submit finishes, but only for the lock holder", async () => {
    const s = fresh();
    await s.updateDraft({ lines: [{ product: "Phone Case", quantity: 1 }] });
    const begun = await s.beginSubmit();
    if (!begun.ok) throw new Error("expected the lock");
    await s.finishSubmit("someone-else");
    expect(await s.getDraft()).not.toBeNull();
    await s.finishSubmit(begun.token);
    expect(await s.getDraft()).toBeNull();
  });

  it("keeps the draft and unlocks it when the submit fails", async () => {
    const s = fresh();
    await s.updateDraft({ lines: [{ product: "Phone Case", quantity: 1 }] });
    const begun = await s.beginSubmit();
    if (!begun.ok) throw new Error("expected the lock");
    await s.abortSubmit(begun.token);
    expect((await s.getDraft())!.lines).toHaveLength(1);
    expect((await s.beginSubmit()).ok).toBe(true);
  });

  it("lets a new submit try again once an abandoned lock is a minute old", async () => {
    const s = fresh();
    await s.updateDraft({ lines: [{ product: "Phone Case", quantity: 1 }] });
    const t0 = Date.now();
    await runInDurableObject(s, (instance) => instance.beginSubmit(t0));
    expect(await runInDurableObject(s, (instance) => instance.beginSubmit(t0 + 30_000))).toEqual({ ok: false, reason: "busy" });
    expect((await runInDurableObject(s, (instance) => instance.beginSubmit(t0 + 61_000))).ok).toBe(true);
  });
});
