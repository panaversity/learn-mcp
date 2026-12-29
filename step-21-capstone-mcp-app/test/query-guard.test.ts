import { describe, expect, it } from "vitest";
import rlsMigrationSql from "../db/migrations/0003_forced_row_level_security.sql?raw";
import schemaSql from "../db/migrations/0001_inventory_schema.sql?raw";
import settingsSource from "../src/company-settings.ts?raw";
import auditSource from "../src/audit.ts?raw";

const BUSINESS_TABLES = [
  "public.suppliers",
  "public.locations",
  "public.products",
  "public.stock_levels",
  "public.stock_movements",
  "public.purchase_orders",
  "public.purchase_order_lines",
  "public.company_settings",
  "public.audit_log"
] as const;

function hasTenantFilter(sql: string): boolean {
  const normalized = sql.replace(/\s+/g, " ");
  if (/^\s*INSERT\s+INTO\b/i.test(normalized)) {
    return /\(\s*org_id\s*,/i.test(normalized);
  }
  return /\bWHERE\b[\s\S]*\borg_id\s*=\s*\$\d+/i.test(normalized);
}

describe("inventory schema and forced RLS migration", () => {
  it("gives every business table an org_id column", () => {
    for (const table of BUSINESS_TABLES) {
      expect(schemaSql, table).toContain(`${table} (`);
    }
    expect(schemaSql.match(/^\s*org_id TEXT /gm)?.length).toBeGreaterThanOrEqual(BUSINESS_TABLES.length);
  });

  it("enables and forces RLS for all roles on all business tables and closes Lesson 19.10 gaps", () => {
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
    expect(sqlNoComments).toContain("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, stockroom_connector");
  });
});

describe("forTenant boundary & SQL query org_id check", () => {
  for (const [name, source] of [["company-settings.ts", settingsSource], ["audit.ts", auditSource]] as const) {
    it(`routes ${name} database calls through forTenant and scopes each query to org_id`, () => {
      expect(source).toContain("forTenant(");
      expect(source).not.toContain("withPostgresClient");
      expect(source).not.toContain("withTransaction");
      expect(source).not.toMatch(/new\s+Client\b/);
      const sqlLiterals = [...source.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
      const businessQueries = sqlLiterals.filter((sql) => /\b(?:FROM|INTO|UPDATE)\s+public\./i.test(sql));
      expect(businessQueries.length).toBeGreaterThan(0);
      for (const sql of businessQueries) {
        expect(hasTenantFilter(sql), `Business query in ${name} is missing org_id filter:\n${sql}`).toBe(true);
      }
    });
  }
});
