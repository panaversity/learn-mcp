import { describe, expect, it } from "vitest";
import type { Query } from "../src/db";
import {
  DASHBOARD_INTENTS,
  DASHBOARD_INTENT_GUIDE,
  formatRows,
  seedDemoInventory,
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

describe("the demo inventory", () => {
  /**
   * The seed used to write a zero-quantity movement for a product with nothing
   * on hand, which the ledger rejects (check quantity <> 0). Its transactions are
   * not covered by the other tests, so the rule is pinned here: a movement is
   * only written when there is a real number to write.
   */
  const recordSeed = async () => {
    const movements: { sku: string; quantity: number }[] = [];
    let currentSku = "";

    const query = (async (text: string, params: unknown[] = []) => {
      if (/count\(\*\)::int as products/.test(text)) return [{ products: 0 }];
      if (/insert into public\.suppliers/.test(text)) return [{ id: `supplier-${String(params[1])}` }];
      if (/insert into public\.products/.test(text)) {
        currentSku = String(params[1]);
        return [{ id: `product-${currentSku}` }];
      }
      if (/insert into public\.stock_movements/.test(text)) {
        movements.push({ sku: currentSku, quantity: Number(params[2]) });
        return [];
      }
      throw new Error(`unexpected query: ${text}`);
    }) as unknown as Query;

    const result = await seedDemoInventory(query, "org_stockroom", "user_ali");
    return { result, movements };
  };

  it("never writes a zero-quantity movement", async () => {
    const { result, movements } = await recordSeed();

    expect(result.created).toBe(true);
    expect(movements.length).toBeGreaterThan(0);
    expect(movements.filter((movement) => movement.quantity === 0)).toEqual([]);
  });

  it("writes no movement for a product seeded with nothing on hand", async () => {
    const { movements } = await recordSeed();

    // ENV-DLX-50 is the one demo product with 0 on hand: its count is the sum
    // of no rows, so it must not get an opening count or a sales movement.
    expect(movements.some((movement) => movement.sku === "ENV-DLX-50")).toBe(false);
    expect(movements.some((movement) => movement.sku === "PAP-A4-500")).toBe(true);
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
