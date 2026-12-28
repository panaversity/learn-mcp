import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { WIDGETS } from "../widgets";
import { withErrorHandling } from "./errors";

// Payload budget: the form gets the choices it needs and no more. A company
// with a bigger catalogue sees the first ones by name and can still type.
const MAX_CHOICES = 200;

const inputSchema = z.object({
  customer: z
    .string()
    .trim()
    .max(254, "customer can be at most 254 characters.")
    .optional()
    .describe("Pre-select this customer in the form: their exact email or name, if the user already said who the order is for."),
  items: z
    .array(
      z.object({
        product: z.string().trim().min(2).max(100).describe("A product name the user mentioned."),
        quantity: z.number().int().min(1).max(10_000).describe("How many units."),
      }),
    )
    .max(50, "At most 50 products.")
    .optional()
    .describe("Pre-fill these lines, if the user already said what to order. The user can still change them."),
});
type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  customers: z.array(z.object({ name: z.string(), email: z.string(), city: z.string().nullable() })),
  products: z.array(z.object({ name: z.string(), category: z.string(), list_price: z.number() })),
  more_customers: z.boolean(),
  more_products: z.boolean(),
  prefill: z.object({
    customer: z.string().nullable(),
    items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  }),
});
type Output = z.infer<typeof outputSchema>;

/**
 * Step 9: opens the OrderForm widget. It only READS (the company's customers
 * and products, for the form's pickers). The order itself is created by
 * create_order, which the widget calls back through the host when the user
 * presses "Create order": that click is the user's confirmation.
 */
export function registerOpenOrderForm(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Show the user an interactive order-entry FORM for the signed-in company, where they pick the customer, products and quantities, see the total at list prices, and press Create order themselves. Use this whenever the user wants to enter, place, take or draft a new order (\"new order for Harbor\", \"I need to put in an order\"), especially when they haven't given every detail. In an app that shows no widgets, ask for the details in the chat and use create_order instead. Pass any customer, products and quantities they already mentioned as customer and items to pre-fill it. The form creates the order itself, so don't call create_order afterwards for the same order. It only reads data, and only this company's.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.orderForm.uri } },
    },
    withErrorHandling("open_order_form", async ({ customer, items }: Input) => {
      const [customers, products] = await forTenant({ tenant, databaseUrl }, async (db) => [
        (await db.query<Output["customers"][number]>(
          `select name, email, city from customers where org_id = $1 order by name, email limit $2`,
          [tenant.orgId, MAX_CHOICES + 1],
        )).rows,
        (await db.query<Output["products"][number]>(
          `select p.name, c.name as category, p.list_price::float8 as list_price
           from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id
           where p.org_id = $1 order by p.name limit $2`,
          [tenant.orgId, MAX_CHOICES + 1],
        )).rows,
      ] as const, { readOnly: true });

      // Pre-fill only with things that exist, matched the same way create_order matches.
      const wanted = customer?.toLowerCase();
      const match = wanted ? customers.find((c) => c.email.toLowerCase() === wanted || c.name.toLowerCase() === wanted) : undefined;
      const prefillItems = (items ?? []).flatMap((i) => {
        const product = products.find((p) => p.name.toLowerCase() === i.product.toLowerCase());
        return product ? [{ product: product.name, quantity: i.quantity }] : [];
      });

      const result: Output = {
        customers: customers.slice(0, MAX_CHOICES),
        products: products.slice(0, MAX_CHOICES),
        more_customers: customers.length > MAX_CHOICES,
        more_products: products.length > MAX_CHOICES,
        prefill: { customer: match?.email ?? null, items: prefillItems },
      };
      const skipped = (items?.length ?? 0) - prefillItems.length;
      const text = [
        `Opened the order form for ${tenant.orgName} (${result.customers.length} customers, ${result.products.length} products to choose from).`,
        match ? `Customer pre-selected: ${match.name} (${match.email}).` : customer ? `No customer "${customer}" was found, so none is pre-selected.` : "",
        prefillItems.length ? `Pre-filled: ${prefillItems.map((i) => `${i.quantity} x ${i.product}`).join(", ")}.` : "",
        skipped > 0 ? `${skipped} product(s) weren't found by exact name and were left out.` : "",
        "The user reviews it and presses Create order; no order exists until they do.",
      ]
        .filter(Boolean)
        .join("\n");
      return { content: [{ type: "text", text }], structuredContent: result };
    }, { tenant }),
  );
}
