import { describe, expect, it } from "vitest";
import {
  DASHBOARD_INTENTS,
  DASHBOARD_INTENT_GUIDE,
  formatRows,
  statusFor,
  suggestedQuantity,
} from "../src/inventory";
import { decideRate, WRITE_LIMIT_PER_MINUTE } from "../src/user-state";

/**
 * The small decisions the whole app depends on, as pure functions.
 *
 * If `statusFor` and the SQL disagree, a product can be marked "in stock" on one
 * screen and "low" on another, so these two rules are tested on their edges
 * rather than only in a happy path.
 */
describe("the reorder rule", () => {
  it("calls zero or less out of stock", () => {
    expect(statusFor(0, 10)).toBe("out");
    expect(statusFor(-3, 10)).toBe("out");
  });

  it("calls a product at its reorder point low, not ok", () => {
    expect(statusFor(10, 10)).toBe("low");
    expect(statusFor(11, 10)).toBe("ok");
  });

  it("never suggests a negative order", () => {
    expect(suggestedQuantity(50, 30)).toBe(0);
    expect(suggestedQuantity(0, 30)).toBe(30);
    expect(suggestedQuantity(12, 30)).toBe(18);
  });
});

describe("the dashboard", () => {
  it("has a one-line guide for every intent, and no extras", () => {
    expect(Object.keys(DASHBOARD_INTENT_GUIDE).sort()).toEqual([...DASHBOARD_INTENTS].sort());
    for (const intent of DASHBOARD_INTENTS) {
      expect(DASHBOARD_INTENT_GUIDE[intent].length).toBeGreaterThan(10);
    }
  });
});

describe("formatRows", () => {
  it("renders a markdown table the model can quote", () => {
    const text = formatRows([{ sku: "PAP-A4-500", on_hand: 18 }]);
    expect(text).toContain("| sku | on_hand |");
    expect(text).toContain("| PAP-A4-500 | 18 |");
  });

  it("says so when there is nothing to show", () => {
    expect(formatRows([])).toBe("No rows matched.");
  });
});

describe("the write limit", () => {
  it("allows the limit and refuses the next call with a wait", () => {
    const start = 1_000_000;
    let window = null;
    for (let index = 0; index < WRITE_LIMIT_PER_MINUTE; index += 1) {
      const { next, decision } = decideRate(window, start + index);
      expect(decision.allowed).toBe(true);
      window = next;
    }

    const refused = decideRate(window, start + WRITE_LIMIT_PER_MINUTE);
    expect(refused.decision.allowed).toBe(false);
    expect(refused.decision.retryAfterMs).toBeGreaterThan(0);
  });

  it("resets when the minute is over", () => {
    const { next } = decideRate(null, 0);
    expect(decideRate(next, 60_001).decision.allowed).toBe(true);
  });
});
