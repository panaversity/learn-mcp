import { describe, expect, it } from "vitest";
import { createOrder } from "../src/sales/sales.js";
import type { TxQueryable } from "../src/sales/db.js";

function fakeDb(monthToDateTotal: number) {
  const outboxNames: string[] = [];
  const db: TxQueryable = {
    async query(text: string, params?: unknown[]) {
      if (text.includes("SELECT 1 AS ok FROM customers")) return { rows: [{ ok: 1 }] };
      if (text.includes("SELECT product_id, unit_price")) return { rows: [{ product_id: "p1", unit_price: 20 }] };
      if (text.includes("SELECT name FROM customers")) return { rows: [{ name: "Acme" }] };
      if (text.includes("SELECT sales_threshold")) return { rows: [{ t: 100 }] };
      if (text.includes("COALESCE(sum(i.quantity*i.unit_price)")) return { rows: [{ total: monthToDateTotal }] };
      if (text.includes("INSERT INTO events_outbox")) {
        outboxNames.push(String(params?.[2]));
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  return { db, outboxNames };
}

async function namesFor(total: number) {
  const { db, outboxNames } = fakeDb(total);
  await createOrder(db, "org-demo", { customerId: "cust-1", items: [{ productId: "p1", quantity: 1 }] }, { userId: "user-1", requestId: "req-1" });
  return outboxNames;
}

describe("sales.threshold_reached crossing", () => {
  it("writes the threshold event when this order reaches the configured target", async () => {
    expect(await namesFor(100)).toEqual(["order.created", "sales.threshold_reached"]);
  });

  it("does not write another threshold event when sales were already above target", async () => {
    expect(await namesFor(150)).toEqual(["order.created"]);
  });
});
