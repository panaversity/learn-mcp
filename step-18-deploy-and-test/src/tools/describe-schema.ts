import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { withErrorHandling } from "./errors";

// The business tables, each with a sentence that tells the model what one row is.
const TABLES = {
  customers: "One row per customer (a shop that buys from the company), with its current city and email.",
  categories: "One row per product category.",
  products: "One row per product, its category and its list price today.",
  orders: "One row per order: its number, customer and date.",
  order_items: "One row per product on an order, with the quantity and the price actually paid (unit_price, kept on purpose even when the list price changes).",
} as const;
type TableName = keyof typeof TABLES;
const TABLE_NAMES = Object.keys(TABLES) as [TableName, ...TableName[]];

const inputSchema = z.object({
  table: z.enum(TABLE_NAMES).optional().describe("Describe only this table. Leave out to describe all five."),
});

const outputSchema = z.object({
  tables: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      rowsInYourCompany: z.number(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string(), referencedColumns: z.array(z.string()) })),
      uniqueKeys: z.array(z.array(z.string())),
      checks: z.array(z.string()),
    }),
  ),
});

// Read from Postgres's own catalog, so the answer always matches the real
// schema after every migration. Table names come from the enum above, never
// from free text.
const COLUMNS_SQL = `
  select table_name, column_name, data_type, is_nullable = 'YES' as nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = any($1::text[])
  order by table_name, ordinal_position`;

const CONSTRAINTS_SQL = `
  select c.conrelid::regclass::text as table_name, c.contype as kind,
         array(select a.attname::text from unnest(c.conkey) with ordinality k(attnum, i)
               join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum order by k.i) as columns,
         c.confrelid::regclass::text as ref_table,
         array(select a.attname::text from unnest(c.confkey) with ordinality k(attnum, i)
               join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum order by k.i) as ref_columns,
         pg_get_constraintdef(c.oid) as definition
  from pg_constraint c
  where c.conrelid = any($1::text[]::regclass[])
  order by c.conname`;

// How many rows the CALLER's company has in each table, never anyone else's.
const COUNTS_SQL = `
  select 'customers' as table_name, count(*)::int as n from customers where org_id = $1
  union all select 'categories', count(*)::int from categories where org_id = $1
  union all select 'products', count(*)::int from products where org_id = $1
  union all select 'orders', count(*)::int from orders where org_id = $1
  union all select 'order_items', count(*)::int from order_items where org_id = $1`;

type ColumnRow = { table_name: string; column_name: string; data_type: string; nullable: boolean };
type ConstraintRow = { table_name: string; kind: string; columns: string[]; ref_table: string | null; ref_columns: string[]; definition: string };

export function registerDescribeSchema(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "For the database designer, not for sales questions. Describe the signed-in company's sales database: its five tables (customers, categories, products, orders, order_items), each table's columns, primary key, foreign keys, unique keys and checks, and how many rows the company has in each. Use this when the user asks how the data is organized, what a table or column means, or how tables relate, or before explaining an answer from answer_business_question. It only reads.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("describe_schema", async ({ table }: z.infer<typeof inputSchema>) => {
      const names = table ? [table] : TABLE_NAMES;
      const [columns, constraints, counts] = await forTenant({ tenant, databaseUrl }, async (db) => [
        (await db.query<ColumnRow>(COLUMNS_SQL, [names])).rows,
        (await db.query<ConstraintRow>(CONSTRAINTS_SQL, [names.map((n) => `public.${n}`)])).rows,
        (await db.query<{ table_name: string; n: number }>(COUNTS_SQL, [tenant.orgId])).rows,
      ] as const, { readOnly: true });

      const tables = names.map((name) => {
        const own = constraints.filter((c) => c.table_name === name);
        return {
          name,
          description: TABLES[name],
          rowsInYourCompany: counts.find((c) => c.table_name === name)?.n ?? 0,
          columns: columns.filter((c) => c.table_name === name).map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
          primaryKey: own.find((c) => c.kind === "p")?.columns ?? [],
          foreignKeys: own
            .filter((c) => c.kind === "f")
            .map((c) => ({ columns: c.columns, references: c.ref_table ?? "", referencedColumns: c.ref_columns })),
          uniqueKeys: own.filter((c) => c.kind === "u").map((c) => c.columns),
          checks: own.filter((c) => c.kind === "c").map((c) => c.definition),
        };
      });

      const text = tables
        .map(
          (t) =>
            `${t.name} (${t.rowsInYourCompany} rows in ${tenant.orgName}): ${t.description}\n` +
            `  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}\n` +
            `  primary key: (${t.primaryKey.join(", ")})` +
            t.foreignKeys.map((f) => `\n  foreign key: (${f.columns.join(", ")}) -> ${f.references} (${f.referencedColumns.join(", ")})`).join(""),
        )
        .join("\n");
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    }, { tenant }),
  );
}
