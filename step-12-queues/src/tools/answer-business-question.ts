import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { QUESTIONS, QUESTION_NAMES } from "../sales/questions";
import { withErrorHandling } from "./errors";

// The list of questions goes into the schema itself, so the model sees every
// name it may pick and what each one answers.
const questionList = QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].summary}`).join("\n");

const inputSchema = z.object({
  question: z.enum(QUESTION_NAMES).describe(`Which question to answer. One of:\n${questionList}`),
  limit: z
    .number()
    .int("limit must be a whole number.")
    .min(1, "limit must be at least 1.")
    .max(25, "limit can be at most 25.")
    .default(10)
    .describe("For questions that list things (top_products, largest_orders and so on): how many rows, 1 to 25. Defaults to 10. Ignored by the others."),
});

const outputSchema = z.object({
  question: z.enum(QUESTION_NAMES),
  description: z.string(),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
});

export function registerAnswerBusinessQuestion(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed questions about the signed-in company's sales (revenue by month, top products and customers, revenue by category or city, average order value, customer order history, products never sold, price changes, largest orders) from its sales database, as a small text table. Use this for those specific questions. To SHOW revenue over time or a ranking of products or customers as a chart, use get_sales_summary instead; to SHOW or browse orders as a table, use list_orders. Pick the closest question; if none fits, say which questions you can answer rather than guessing. Amounts are in US dollars. It only reads data, and only this company's.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("answer_business_question", async ({ question, limit }: z.infer<typeof inputSchema>) => {
      const { summary, usesLimit, sql } = QUESTIONS[question];
      // Values travel separately from the SQL text ($1, $2), so they can never change the query.
      const params = usesLimit ? [tenant.orgId, limit] : [tenant.orgId];
      const rows = await forTenant({ tenant, databaseUrl }, async (db) => (await db.query(sql, params)).rows, { readOnly: true });

      const result = { question, description: summary, rows };
      const text =
        rows.length === 0
          ? `No data for ${question} in ${tenant.orgName}. If the company has no sales yet, there is nothing to report.`
          : `${summary}\n${rows.map((row) => JSON.stringify(row)).join("\n")}`;
      return { content: [{ type: "text", text }], structuredContent: result };
    }, { tenant }),
  );
}
