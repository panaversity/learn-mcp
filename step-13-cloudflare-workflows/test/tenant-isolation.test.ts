import { describe, expect, it } from "vitest";
import rlsMigration from "../db/migrations/0003_row_level_security.sql?raw";
import dbSource from "../src/db.ts?raw";

/**
 * Tenant isolation, checked from the two files that implement it.
 *
 * The real proof is `npm run db:verify-rls`, which acts as one company against a
 * live Postgres and must find nothing of another company's (the data matrix from
 * book lesson 19.12). These checks run everywhere, including CI, and catch the
 * edit that would quietly remove the guarantee: a table without FORCE, a policy
 * without WITH CHECK, a session-level company setting, a view that reads with
 * the owner's rights, or TRUNCATE left in place.
 */

const BUSINESS_TABLES = [
  "staging.flat_sales",
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
];

// One line, so an assertion does not depend on how the SQL file is wrapped.
const sql = rlsMigration.replace(/\s+/g, " ");
const source = dbSource.replace(/\s+/g, " ");

describe("row-level security migration", () => {
  it("enables and forces row-level security on every business table", () => {
    for (const table of BUSINESS_TABLES) {
      expect(sql).toContain(`alter table ${table} enable row level security;`);
      expect(sql).toContain(`alter table ${table} force row level security;`);
    }
  });

  it("gives every table the same policy, with USING and WITH CHECK", () => {
    for (const table of BUSINESS_TABLES) {
      expect(sql).toContain(
        `create policy tenant_isolation on ${table} using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));`,
      );
    }
    // Six tables, six policies: no table is left without one.
    expect(sql.match(/create policy /g)?.length).toBe(BUSINESS_TABLES.length);
  });

  it("fails closed when no company is set", () => {
    const settings = sql.match(/current_setting\('app\.tenant_id', true\)/g) ?? [];
    // One per USING and one per WITH CHECK, on every table.
    expect(settings).toHaveLength(BUSINESS_TABLES.length * 2);
    // A missing_ok argument of false would raise an error instead of returning
    // null, so a query with no company must use `true`.
    expect(sql).not.toContain("current_setting('app.tenant_id')");
  });

  it("keeps the sample year outside the business tables", () => {
    expect(sql).toContain("create schema if not exists demo;");
    expect(sql).toContain("create table if not exists demo.customers as select * from public.customers where org_id = 'demo';");
    expect(sql).toContain("grant select on all tables in schema demo to public;");
    // Read-only for everyone: no write grant on the sample schema.
    expect(sql).not.toMatch(/grant (insert|update|delete|all)/i);
  });

  it("closes the gaps row-level security does not cover", () => {
    expect(sql).toContain(
      "create or replace view public.vw_order_revenue with (security_invoker = true) as",
    );
    expect(sql).toContain(
      "create or replace view public.vw_monthly_revenue with (security_invoker = true) as",
    );
    expect(sql).toContain("revoke truncate on staging.flat_sales from public;");
    expect(sql).toContain(
      "revoke truncate on public.customers, public.categories, public.products, public.orders, public.order_items from public;",
    );
    // No function may run with the owner's rights (it would skip the policies),
    // and the migration never changes a role's attributes.
    expect(sql.toLowerCase()).not.toContain("security definer");
    expect(sql.toLowerCase()).not.toMatch(/alter role|create role/);
  });
});

describe("forTenant", () => {
  it("sets the company for one transaction only", () => {
    // The third argument of set_config is `true`: transaction-local, so the
    // setting cannot survive on a pooled connection into the next request.
    expect(source).toContain("select set_config('app.tenant_id', $1, true)");
    expect(source).toContain("client.query(\"begin\")");
    expect(source).toContain("client.query(\"commit\")");
    expect(source).toContain("client.query(\"rollback\")");
  });

  it("opens the connection through the Hyperdrive binding", () => {
    expect(source).toContain("env.HYPERDRIVE?.connectionString");
    expect(source).not.toContain("NEON_DATABASE_URL");
  });
});
