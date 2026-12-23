import { describe, expect, it } from "vitest";
import { withSpan } from "../../src/observability/spans";

// Step 17: custom spans must never change what the work does. In tests tracing
// is off, so these also prove a span is a harmless no-op where nothing records.
describe("withSpan", () => {
  it("returns the work's result", async () => {
    expect(await withSpan("unit.test", { "stockroom.org_id": "orgA", skipped: undefined }, async () => 42)).toBe(42);
  });

  it("rethrows the work's error unchanged", async () => {
    const boom = new RangeError("boom");
    await expect(withSpan("unit.test", {}, async () => { throw boom; })).rejects.toBe(boom);
  });

  it("nests, so a tool span can hold its database span", async () => {
    const order: string[] = [];
    await withSpan("outer", {}, async () => {
      order.push("outer");
      await withSpan("inner", {}, async () => { order.push("inner"); });
    });
    expect(order).toEqual(["outer", "inner"]);
  });
});
