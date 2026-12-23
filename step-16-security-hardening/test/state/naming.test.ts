import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userStateFor } from "../../src/state";

// Step 11: every UserState is named from the verified company AND user, so the
// same user id in two companies reaches two separate objects with separate
// storage. No database or token needed: these call the binding directly.
const inA = { orgId: "orgA123", userId: "sameUser1" };
const inB = { orgId: "orgB456", userId: "sameUser1" }; // same user id, other company

describe("userStateFor", () => {
  it("names the object org:<orgId>:user:<userId>", () => {
    expect(userStateFor(inA).id.name).toBe("org:orgA123:user:sameUser1");
  });

  it("reaches the same object for the same company and user", () => {
    expect(userStateFor(inA).id.equals(userStateFor({ ...inA }).id)).toBe(true);
  });

  it("never lets the same user id in two companies share an object", async () => {
    const a = userStateFor(inA);
    const b = userStateFor(inB);
    expect(a.id.equals(b.id)).toBe(false);

    // Something written in A's object must not be visible in B's.
    await runInDurableObject(a, (_instance, state) => state.storage.kv.put("probe", "written in company A"));
    const seenInB = await runInDurableObject(b, (_instance, state) => state.storage.kv.get("probe"));
    const seenInA = await runInDurableObject(a, (_instance, state) => state.storage.kv.get("probe"));
    expect(seenInB).toBeUndefined();
    expect(seenInA).toBe("written in company A");
  });

  it("refuses ids that could forge another company's name", () => {
    expect(() => userStateFor({ orgId: "orgA123", userId: "x:org:orgB456" })).toThrow(/Unsafe user id/);
    expect(() => userStateFor({ orgId: "orgB456:user:sameUser1", userId: "y" })).toThrow(/Unsafe company id/);
  });

  it("uses the binding defined in this Worker", () => {
    expect(env.USER_STATE).toBeDefined();
  });
});
