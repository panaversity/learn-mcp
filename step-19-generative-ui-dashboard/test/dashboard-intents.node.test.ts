import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DASHBOARD_INTENTS } from "../src/dashboard-intents.js";
import { WIDGETS } from "../src/widgets.js";
import { MONTHLY_SALES_REVIEW_MD } from "../src/skills.js";
const widgets = new Set(Object.values(WIDGETS).map((widget) => widget.file));
const tools = new Set(["get_sales_summary", "get_dashboard_kpis", "list_orders", "answer_business_question", "create_order"]);
describe("dashboard intent catalog and evaluation set", () => {
 it("maps ten intents to real tools and composable widgets", () => {
  expect(DASHBOARD_INTENTS).toHaveLength(10);
  expect(Object.keys(WIDGETS)).toHaveLength(5);
  for (const intent of DASHBOARD_INTENTS) { const supporting = "supportingTools" in intent ? intent.supportingTools : []; for (const tool of [intent.tool, ...supporting]) expect(tools.has(tool)).toBe(true); expect(intent.widgets.length).toBeGreaterThan(0); for (const widget of intent.widgets) expect(widgets.has(widget)).toBe(true); }
 });
 it("serves all ten routes through the shared monthly review skill", () => {
  for (const label of ["Monthly revenue trend", "Recent orders", "Top products", "Best customers", "Category performance", "City performance", "Average order value", "Repeat customers", "Create an order", "Monthly review"]) expect(MONTHLY_SALES_REVIEW_MD).toContain(label);
 });
 it("contains twenty prompt expectations covering all ten intents", () => {
  const data = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../evals/dashboard-intents.json"), "utf8"));
  expect(data.prompts).toHaveLength(20);
  expect(new Set(data.prompts.map((x: {expected_tool:string})=>x.expected_tool)).size).toBeGreaterThan(1);
  for (const intent of DASHBOARD_INTENTS) expect(data.prompts.filter((x: {id:string})=>x.id.startsWith(`${intent.id}-`))).toHaveLength(2);
  for (const intent of DASHBOARD_INTENTS) {
    for (const prompt of data.prompts.filter((x: {id:string})=>x.id.startsWith(`${intent.id}-`))) {
      expect(prompt.expected_tool).toBe(intent.tool);
      expect(prompt.expected_widgets).toEqual([...intent.widgets]);
    }
  }
  for (const item of data.prompts) { expect(item.prompt.length).toBeGreaterThan(12); expect(tools.has(item.expected_tool)).toBe(true); for (const widget of item.expected_widgets) expect(widgets.has(widget)).toBe(true); }
 });
});
