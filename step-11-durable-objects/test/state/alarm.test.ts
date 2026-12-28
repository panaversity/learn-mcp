import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userStateFor } from "../../src/state";
import { DRAFT_TTL_MS, WRITE_WINDOW_MS } from "../../src/state/user-state";

// Step 11: the UserState alarm that deletes drafts left untouched for 24 hours.
// The tests pass their own clock to updateDraft and cleanUp, or fire the alarm
// at once with runDurableObjectAlarm, instead of waiting a day.
let n = 0;
const fresh = () => userStateFor({ orgId: "orgAlarmTest", userId: `user${++n}` });
const HOUR = 3_600_000;
const line = { product: "Phone Case", quantity: 1 };

/** Everything the object has stored, and its alarm. */
const storageOf = (s: ReturnType<typeof fresh>) =>
  runInDurableObject(s, async (_o, state) => ({ keys: [...state.storage.kv.list()].map(([k]) => k), alarm: await state.storage.getAlarm() }));

describe("UserState alarm", () => {
  it("sets an alarm 24 hours after each draft change", async () => {
    const s = fresh();
    const t = Date.now();
    await runInDurableObject(s, (o) => o.updateDraft({ lines: [line] }, t));
    expect((await storageOf(s)).alarm).toBe(t + DRAFT_TTL_MS);
  });

  it("deletes a draft untouched for 24 hours, and then all the object's storage", async () => {
    const s = fresh();
    await runInDurableObject(s, (o) => o.updateDraft({ lines: [line] }, Date.now() - 25 * HOUR));
    // Its alarm is already due: fire it now, as Cloudflare would.
    expect(await runDurableObjectAlarm(s)).toBe(true);
    expect(await s.getDraft()).toBeNull();
    expect(await storageOf(s)).toEqual({ keys: [], alarm: null });
  });

  it("keeps a draft that was touched since, and moves the alarm to its new time", async () => {
    const s = fresh();
    const t = Date.now();
    await runInDurableObject(s, (o) => o.updateDraft({ lines: [line] }, t - 23 * HOUR));
    await runInDurableObject(s, (o) => o.updateDraft({ customer: "a@example.com" }, t));
    // The first change's 24 hours are up, but the second restarted them.
    expect(await runInDurableObject(s, (o) => o.cleanUp(t + 2 * HOUR))).toEqual({ draftDeleted: false, empty: false });
    expect(await s.getDraft()).not.toBeNull();
    expect((await storageOf(s)).alarm).toBe(t + DRAFT_TTL_MS);
  });

  it("never deletes a draft while it is being submitted", async () => {
    const s = fresh();
    const t = Date.now();
    await runInDurableObject(s, (o) => o.updateDraft({ lines: [line] }, t - 25 * HOUR));
    await runInDurableObject(s, (o) => o.beginSubmit(t));
    expect(await runInDurableObject(s, (o) => o.cleanUp(t + 1000))).toEqual({ draftDeleted: false, empty: false });
    // It looks again once the submit lock would have run out.
    expect((await storageOf(s)).alarm).toBe(t + 1000 + 60_000);
  });

  it("forgets rate-limit times once they leave the window", async () => {
    const s = fresh();
    const t = Date.now();
    await runInDurableObject(s, (o) => o.takeWriteSlot(t));
    expect((await storageOf(s)).alarm).toBe(t + WRITE_WINDOW_MS);
    expect(await runInDurableObject(s, (o) => o.cleanUp(t + WRITE_WINDOW_MS))).toEqual({ draftDeleted: false, empty: true });
    expect(await storageOf(s)).toEqual({ keys: [], alarm: null });
  });
});
