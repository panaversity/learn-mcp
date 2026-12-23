import { describe, expect, it } from "vitest";
import { renderSuppliers, renderCatalog, weeklyStockCheckMessage } from "../src/reference-data.js";

describe("reference data resources", () => {
  it("renders suppliers as a markdown table and escapes pipes", () => {
    const md = renderSuppliers([{ supplier_id: "s1", name: "A|B", contact_email: "a@x.test", payment_terms: "Net 30", active: true }]);
    expect(md).toContain("| A\\|B | Net 30 | a@x.test | yes |");
  });

  it("explains an empty supplier list instead of inventing rows", () => {
    expect(renderSuppliers([])).toContain("No suppliers");
  });

  it("marks products at or below the reorder point", () => {
    const md = renderCatalog([
      { product_id: "p1", sku: "STK-1", name: "Carton", reorder_point: 10, quantity_on_hand: 7 },
      { product_id: "p2", sku: "STK-2", name: "Tape", reorder_point: 5, quantity_on_hand: 50 },
    ]);
    expect(md).toContain("| STK-1 | Carton | 7 | 10 | yes |");
    expect(md).toContain("| STK-2 | Tape | 50 | 5 | no |");
  });

  it("treats a product with no stock row as zero on hand", () => {
    expect(renderCatalog([{ product_id: "p3", sku: "S", name: "N", reorder_point: 0, quantity_on_hand: null }])).toContain("| 0 | 0 | yes |");
  });

  it("starter prompt names the tools, the tenant rule and the no-auto-send rule", () => {
    const msg = weeklyStockCheckMessage();
    expect(msg).toContain("list_inventory");
    expect(msg).toContain("low_stock_only=true");
    expect(msg).toContain("Never ask for or accept a company or user id");
    expect(msg).toContain("never sends it");
  });
});
