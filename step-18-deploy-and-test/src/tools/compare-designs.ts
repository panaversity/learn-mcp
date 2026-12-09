import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { withErrorHandling } from "./errors";

type Row = Record<string, string | number | string[] | number[] | null>;

/**
 * Each comparison asks one question twice: of the original spreadsheet
 * (staging.flat_sales, the sample data every company's demo copy came from,
 * which belongs to no company) and of the normalized tables, for the tenant's
 * company only. Then it lists where the two answers differ and which anomaly
 * caused it. Fixed queries only: the model picks a comparison by name.
 */
const COMPARISONS = {
  customer_cities: {
    summary: "Each customer's city: the spreadsheet repeats it on every row, the customers table stores it once.",
    anomaly:
      "Update anomaly: the spreadsheet repeats each customer's city on every order line, so when a customer moved, only some rows were changed and the sheet now disagrees with itself. The customers table stores each city once, so one update changes it everywhere.",
    spreadsheetSql: `
      select customer_name as customer,
             array_agg(distinct customer_city order by customer_city) as cities,
             count(*)::int as rows
      from staging.flat_sales
      group by customer_name
      order by customer_name`,
    normalizedSql: `
      select name as customer, city
      from customers
      where org_id = $1
      order by name`,
  },
  product_catalog: {
    summary: "The product list: names, categories and prices in the spreadsheet versus the products table.",
    anomaly:
      "1NF violation and update anomaly: some spreadsheet cells hold several products at once, and a product's price is typed on every sale, so a price change leaves several prices with no way to tell which is current. The products table has one row per product with today's list_price, and each sale keeps the price actually paid in order_items.unit_price.",
    spreadsheetSql: `
      select product_name as product,
             array_agg(distinct product_category order by product_category) as categories,
             array_agg(distinct unit_price::float8 order by unit_price::float8) as prices,
             count(*)::int as rows
      from staging.flat_sales
      group by product_name
      order by product_name`,
    normalizedSql: `
      select p.name as product, c.name as category, p.list_price::float8 as list_price
      from products p
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where p.org_id = $1
      order by p.name`,
  },
  revenue_by_category: {
    summary: "Revenue per category, computed from the spreadsheet and from the normalized tables.",
    anomaly:
      "1NF violation: rows that list several products in one cell also list several categories ('Cables, Power'), so the spreadsheet invents categories and can't split their revenue. The normalized tables give each product line one category, and the total stays the same.",
    spreadsheetSql: `
      select product_category as category,
             round(sum(quantity * unit_price), 2)::float8 as revenue
      from staging.flat_sales
      group by product_category
      order by product_category`,
    normalizedSql: `
      select c.name as category,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
      from order_items oi
      join products p   on p.org_id = oi.org_id and p.product_id = oi.product_id
      join categories c on c.org_id = p.org_id  and c.category_id = p.category_id
      where oi.org_id = $1
      group by c.name
      order by c.name`,
  },
} as const;
type ComparisonName = keyof typeof COMPARISONS;
const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

/** Turns the two answers into plain-language differences, one per line. */
function findDifferences(name: ComparisonName, sheet: Row[], tables: Row[]): string[] {
  const differences: string[] = [];
  const byKey = (rows: Row[], key: string) => new Map(rows.map((r) => [String(r[key]), r]));

  if (name === "customer_cities") {
    const current = byKey(tables, "customer");
    for (const row of sheet) {
      const cities = row.cities as string[];
      if (cities.length > 1) {
        differences.push(
          `${row.customer}: the spreadsheet says ${cities.join(" and ")} across its ${row.rows} rows; the customers table has one city, ${current.get(String(row.customer))?.city ?? "(not in this company)"}.`,
        );
      }
    }
    const repeated = sheet.reduce((sum, r) => sum + Number(r.rows), 0);
    differences.push(`The spreadsheet types a city ${repeated} times for ${sheet.length} customers; the customers table stores ${tables.length}.`);
  }

  if (name === "product_catalog") {
    for (const row of sheet) {
      const product = String(row.product);
      const prices = row.prices as number[];
      if (product.includes(",")) {
        differences.push(`"${product}" is a list of products in one cell, not a product. The products table has a row for each.`);
      } else if (prices.length > 1) {
        const listPrice = byKey(tables, "product").get(product)?.list_price;
        differences.push(`${product}: the spreadsheet shows prices ${prices.join(" and ")}; the products table has one list price, ${listPrice ?? "(not in this company)"}, and older sales keep what they paid.`);
      }
    }
    differences.push(`The spreadsheet has ${sheet.length} distinct product cells; the products table has ${tables.length} products.`);
  }

  if (name === "revenue_by_category") {
    const normalized = byKey(tables, "category");
    for (const row of sheet) {
      const category = String(row.category);
      const match = normalized.get(category);
      if (!match) differences.push(`"${category}" exists only in the spreadsheet: a cell listing several categories, with ${row.revenue} of revenue nobody can assign.`);
      else if (match.revenue !== row.revenue) differences.push(`${category}: ${row.revenue} in the spreadsheet, ${match.revenue} in the tables, once the list cells are split up.`);
    }
    const total = (rows: Row[]) => Math.round(rows.reduce((sum, r) => sum + Number(r.revenue), 0) * 100) / 100;
    differences.push(`Total revenue: ${total(sheet)} in the spreadsheet, ${total(tables)} in the tables.`);
  }

  return differences;
}

const inputSchema = z.object({
  comparison: z
    .enum(COMPARISON_NAMES)
    .describe(`Which question to ask of both designs. One of:\n${COMPARISON_NAMES.map((n) => `${n}: ${COMPARISONS[n].summary}`).join("\n")}`),
});

const outputSchema = z.object({
  comparison: z.enum(COMPARISON_NAMES),
  anomaly: z.string(),
  differences: z.array(z.string()),
  spreadsheet: z.array(z.record(z.string(), z.unknown())),
  normalized: z.array(z.record(z.string(), z.unknown())),
});

export function registerCompareDesigns(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized tables",
      description:
        "For the database designer, not for sales questions. Ask one question of both the original sales spreadsheet (one flat table, the sample data the company's tables were built from) and the normalized tables, and report where the answers differ and which anomaly caused it. Use this when the user asks why the old spreadsheet gave wrong or conflicting answers (for example a customer with two different cities, or a product with two prices), or why normalization matters. For ordinary sales questions use answer_business_question instead. It only reads.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("compare_designs", async ({ comparison }: z.infer<typeof inputSchema>) => {
      const spec = COMPARISONS[comparison];
      const [spreadsheet, normalized] = await forTenant({ tenant, databaseUrl }, async (db) => [
        (await db.query<Row>(spec.spreadsheetSql)).rows,
        (await db.query<Row>(spec.normalizedSql, [tenant.orgId])).rows,
      ] as const, { readOnly: true });

      const differences =
        normalized.length === 0
          ? [`${tenant.orgName} has no sales data in the normalized tables yet, so there is nothing to compare. Its owner can copy in the sample data with the seed script.`]
          : findDifferences(comparison, spreadsheet, normalized);

      const result = { comparison, anomaly: spec.anomaly, differences, spreadsheet, normalized };
      const text = `${spec.summary}\n\nDifferences:\n${differences.map((d) => `- ${d}`).join("\n")}\n\nWhy: ${spec.anomaly}`;
      return { content: [{ type: "text", text }], structuredContent: result };
    }, { tenant }),
  );
}
