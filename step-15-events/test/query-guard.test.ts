import { describe, expect, it } from "vitest";
import rlsMigrationSql from "../db/migrations/007_forced_row_level_security.sql?raw";
import salesToolsSource from "../src/sales-tools.ts?raw";
import {
  LIST_ORDERS_SQL,
  NORMALIZED_SUMMARY_SQL,
  SUMMARY_BACKED_QUESTIONS,
  YEAR_ONLY_BUSINESS_QUERIES
} from "../src/sales-queries";

const BUSINESS_TABLES = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
  "normalization.sales_1nf",
  "normalization.orders_2nf",
  "normalization.products_2nf",
  "normalization.order_items_2nf"
] as const;

function hasTenantFilter(sql: string): boolean {
  const normalized = sql.replace(/\s+/g, " ");
  if (/^\s*INSERT\s+INTO\b/i.test(normalized)) {
    return /\(\s*org_id\s*,/i.test(normalized);
  }
  return /\bWHERE\b[\s\S]*\borg_id\s*=\s*\$\d+/i.test(normalized);
}

describe("forced RLS migration", () => {
  it("enables and forces RLS for all roles on all 10 business tables and closes Lesson 19.10 gaps", () => {
    const sqlNoComments = rlsMigrationSql.replace(/--.*$/gm, "");
    for (const table of BUSINESS_TABLES) {
      expect(sqlNoComments).toContain(table);
    }
    expect(sqlNoComments).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sqlNoComments).toContain("FORCE ROW LEVEL SECURITY");
    expect(sqlNoComments).toContain("FOR ALL USING");
    expect(sqlNoComments).toContain("current_setting(''app.tenant_id'', true)");
    expect(sqlNoComments).toContain("WITH CHECK");
    expect(sqlNoComments).not.toMatch(/\bTO\s+stockroom_connector\b/i);
    expect(sqlNoComments).toContain("REVOKE TRUNCATE ON TABLE %s FROM PUBLIC, stockroom_connector, CURRENT_USER");
    expect(sqlNoComments).toContain("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging, normalization FROM PUBLIC, stockroom_connector");
  });
});

describe("forTenant boundary & SQL query org_id check", () => {
  it("routes all sales-tools database calls through forTenant and never imports raw clients", () => {
    expect(salesToolsSource).toContain("forTenant(");
    expect(salesToolsSource).not.toContain("withPostgresClient");
    expect(salesToolsSource).not.toContain("withTransaction");
    expect(salesToolsSource).not.toMatch(/new\s+Client\b/);
  });

  it("includes an explicit org_id predicate in every shared query in sales-queries.ts", () => {
    for (const [name, sql] of Object.entries(NORMALIZED_SUMMARY_SQL)) {
      expect(hasTenantFilter(sql), `NORMALIZED_SUMMARY_SQL.${name} is missing org_id filter`).toBe(true);
    }
    for (const [name, entry] of Object.entries(SUMMARY_BACKED_QUESTIONS)) {
      expect(hasTenantFilter(entry.sql), `SUMMARY_BACKED_QUESTIONS.${name} is missing org_id filter`).toBe(true);
    }
    for (const [name, sql] of Object.entries(YEAR_ONLY_BUSINESS_QUERIES)) {
      expect(hasTenantFilter(sql), `YEAR_ONLY_BUSINESS_QUERIES.${name} is missing org_id filter`).toBe(true);
    }
    expect(hasTenantFilter(LIST_ORDERS_SQL), "LIST_ORDERS_SQL is missing org_id filter").toBe(true);
  });

  it("includes an explicit org_id filter or column in every business-table SQL query inside sales-tools.ts", () => {
    const sqlLiterals = [...salesToolsSource.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    const businessQueries = sqlLiterals.filter((sql) =>
      /(?:\bFROM\b|\bJOIN\b|\bINTO\b|\bUPDATE\b)\s+(?:public|staging|normalization)\./i.test(sql)
    );
    expect(businessQueries.length).toBeGreaterThanOrEqual(5);
    for (const sql of businessQueries) {
      expect(hasTenantFilter(sql), `Business query in sales-tools.ts is missing org_id filter:\n${sql}`).toBe(true);
    }
  });
});
