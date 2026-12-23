import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userStateFor } from "../../src/state";
import { WRITE_LIMIT, WRITE_WINDOW_MS } from "../../src/state/user-state";
import { callTool } from "../helpers/mcp";
import { signIn } from "../helpers/sign-in";

// Step 11: the per-user write limit in UserState.
let n = 0;
const fresh = () => userStateFor({ orgId: "orgLimitTest", userId: `user${++n}` });

describe("UserState write limit", () => {
  it(`allows ${WRITE_LIMIT} writes a minute, refuses the next, and says when to retry`, async () => {
    const s = fresh();
    const t0 = 1_800_000_000_000;
    for (let i = 0; i < WRITE_LIMIT; i++) {
      expect(await runInDurableObject(s, (o) => o.takeWriteSlot(t0 + i * 1000))).toEqual({ ok: true, remaining: WRITE_LIMIT - 1 - i });
    }
    // 30 s after the first write: it leaves the window at t0 + 60 s, so wait 30 s.
    expect(await runInDurableObject(s, (o) => o.takeWriteSlot(t0 + 30_000))).toEqual({
      ok: false,
      retryAfterSeconds: 30,
      retryAt: new Date(t0 + WRITE_WINDOW_MS).toISOString(),
    });
    // Once the first write is a minute old, one more slot opens, and only one.
    expect((await runInDurableObject(s, (o) => o.takeWriteSlot(t0 + WRITE_WINDOW_MS))).ok).toBe(true);
    expect((await runInDurableObject(s, (o) => o.takeWriteSlot(t0 + WRITE_WINDOW_MS))).ok).toBe(false);
  });

  it("never lets parallel calls slip past the limit", async () => {
    const s = fresh();
    const results = await Promise.all(Array.from({ length: WRITE_LIMIT + 10 }, () => s.takeWriteSlot()));
    expect(results.filter((r) => r.ok)).toHaveLength(WRITE_LIMIT);
  });

  it("counts each user separately, also the same user id in another company", async () => {
    const a = userStateFor({ orgId: "orgLimitA", userId: "same" });
    const b = userStateFor({ orgId: "orgLimitB", userId: "same" });
    await Promise.all(Array.from({ length: WRITE_LIMIT }, () => a.takeWriteSlot()));
    expect((await a.takeWriteSlot()).ok).toBe(false);
    expect((await b.takeWriteSlot()).ok).toBe(true);
  });
});

// Through /mcp: needs your Neon dev branch (every /mcp call looks up the
// company's tier). Uses clear_draft, a write tool that touches no database.
describe.skipIf(!env.TEST_OWNER_DATABASE_URL)("write tools and the limit", () => {
  it("refuses the write after the limit with a clear, recoverable error, while reads still work", async () => {
    const user = await signIn("Busy rep");
    for (let i = 0; i < WRITE_LIMIT; i++) {
      expect((await callTool(user.token, "clear_draft")).result?.isError).toBeFalsy();
    }
    const refused = await callTool(user.token, "clear_draft");
    expect(refused.result?.isError).toBe(true);
    expect(JSON.stringify(refused.result?.content)).toMatch(/Rate limit reached.*Try again in \d+ seconds/);

    // Read-only tools aren't limited.
    expect((await callTool(user.token, "view_draft")).result?.isError).toBeFalsy();
  }, 60_000); // sign-in plus 22 calls through /mcp, one after another
});
