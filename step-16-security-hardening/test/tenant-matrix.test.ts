/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { QUESTION_NAMES } from "../src/sales/questions";
import { callTool } from "./helpers/mcp";
import { loadPolicies, policySet } from "./helpers/policies";
import { BUSINESS_TABLES, ownerCounts, removeCompany, seedCompany, type BusinessTable } from "./helpers/seed";
import { signIn, type SignedIn } from "./helpers/sign-in";

/**
 * The data matrix (book lesson 19.12): act as one company against every table
 * and every tool, and find nothing of another company's. Four groups:
 *
 *   1. Query check   the source code: every query filters by company, and
 *                    only forTenant() sets the company.
 *   2. Role check    the database: the Worker's role can't skip the policies,
 *                    every table is forced, and the 19.10 gaps are closed.
 *   3. Table matrix  each table, as no company / company A / company B, read and
 *                    write, directly through the Worker's own role, including
 *                    one pooled connection reused across companies.
 *   4. Tool matrix   each tool, called through /mcp as A and as B.
 *
 * Two test companies: A and B both get the demo data, and B also gets one
 * customer of its own (B_ONLY), so anything of B's showing up for A is easy to spot.
 */
const ownerUrl = env.TEST_OWNER_DATABASE_URL;
const appUrl = env.HYPERDRIVE.connectionString;
const B_ONLY = { name: "Brightline Only Store", email: "only@brightline-only.example", city: "Marfa" };

// ---------- 1. Query check (static, needs no database) ----------

// Vite inlines the source files as text at build time, so this works inside the Workers runtime.
const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const TABLE_REF = /\b(?:from|join|update)\s+(?:categories|products|customers|orders|order_items|policy_documents|policy_passages)\b/gi;
// org_id = $1 (the caller's company), or org_id = <alias>.org_id (a join or
// subquery tied to a row that is itself filtered).
const ORG_COMPARISON = /\b(?:\w+\.)?org_id\s*=\s*(?:\$1\b|\w+\.org_id\b)/gi;

/** Every template literal in a file, with ${NAME} replaced by that file's own `const NAME = \`...\``. */
function sqlStrings(source: string): string[] {
  const literals = [...source.matchAll(/`(?:[^`\\]|\\.)*`/gs)].map((m) => m[0].slice(1, -1));
  const named = new Map([...source.matchAll(/const (\w+) = `((?:[^`\\]|\\.)*)`/gs)].map((m) => [m[1]!, m[2]!]));
  const expand = (text: string, depth = 0): string =>
    depth > 3 ? text : text.replace(/\$\{(\w+)\}/g, (all, name: string) => (named.has(name) ? expand(named.get(name)!, depth + 1) : all));
  return literals.map((l) => expand(l)).filter((l) => /\b(select|update|delete)\b/i.test(l));
}

describe("query check", () => {
  it("every query on a business table filters by the caller's company", () => {
    const problems: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      for (const sql of sqlStrings(source)) {
        const tables = sql.match(TABLE_REF)?.length ?? 0;
        if (tables === 0) continue;
        const comparisons = sql.match(ORG_COMPARISON)?.length ?? 0;
        const usesCaller = /\b(?:\w+\.)?org_id\s*=\s*\$1\b/i.test(sql);
        if (comparisons < tables || !usesCaller) {
          problems.push(`${file}: ${tables} business table(s) but ${comparisons} org_id filter(s)${usesCaller ? "" : ", none on $1"}: ${sql.replace(/\s+/g, " ").trim().slice(0, 120)}...`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("tools reach the database only through forTenant, and only forTenant sets the company", () => {
    const problems: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      if (file.includes("/tools/") && /from "\.\.\/db\/client"/.test(source)) problems.push(`${file} imports db/client directly; use forTenant()`);
      const setsCompany = /set_config\(\s*'app\.tenant_id'/.test(source);
      if (setsCompany && !file.endsWith("/db/tenant.ts")) problems.push(`${file} sets app.tenant_id; only db/tenant.ts may`);
      if (/set_config\([^)]*,\s*false\s*\)/.test(source)) problems.push(`${file} sets a setting for the whole connection (false); use true`);
    }
    expect(problems).toEqual([]);
    expect(sources["../src/db/tenant.ts"]).toContain("set_config('app.tenant_id', $1, true)");
  });
});

// ---------- helpers for groups 2 and 3 ----------

/** On an open connection: runs `work` as one company (or none), in a transaction that is always rolled back. */
async function inTenant<T>(db: Client, orgId: string | null, work: () => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    if (orgId !== null) await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    return await work();
  } finally {
    await db.query("rollback");
  }
}

/** The same, on a new connection as the Worker's own role (stockroom_app). */
function asWorkerRole<T>(orgId: string | null, work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(appUrl, (db) => inTenant(db, orgId, () => work(db)));
}

// Each check talks to the real Neon branch, so the bigger ones get more time.
const SLOW = 90_000;

const count = async (db: Client, sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(sql, params)).rows[0]!.n;

let a: SignedIn;
let b: SignedIn;
let truth: Record<"a" | "b", Record<BusinessTable, number>>;

describe.skipIf(!ownerUrl)("data matrix", () => {
  beforeAll(async () => {
    [a, b] = await Promise.all([signIn("Cedar Co admin"), signIn("Brightline Co admin")]);
    await Promise.all([seedCompany(ownerUrl, a.orgId), seedCompany(ownerUrl, b.orgId)]);
    // Step 8: policy documents and passages too, so the table matrix checks real rows in those tables.
    await Promise.all([loadPolicies(ownerUrl, a.orgId, policySet("a")), loadPolicies(ownerUrl, b.orgId, policySet("b"))]);
    await withDb(ownerUrl, (db) =>
      db.query("insert into customers (org_id, name, email, city) values ($1, $2, $3, $4)", [b.orgId, B_ONLY.name, B_ONLY.email, B_ONLY.city]),
    );
    truth = { a: await ownerCounts(ownerUrl, a.orgId), b: await ownerCounts(ownerUrl, b.orgId) };
  }, SLOW);

  afterAll(async () => {
    await Promise.all([a && removeCompany(ownerUrl, a.orgId), b && removeCompany(ownerUrl, b.orgId)]);
  }, SLOW);

  // ---------- 2. Role check ----------

  it("the Worker's role can't skip row-level security", async () => {
    const role = await asWorkerRole(null, async (db) =>
      (await db.query(`
        select r.rolname as name, r.rolsuper as superuser, r.rolbypassrls as bypassrls,
               (select count(*)::int from pg_auth_members m where m.member = r.oid) as member_of
        from pg_roles r where r.rolname = current_user`)).rows[0],
    );
    expect(role).toEqual({ name: "stockroom_app", superuser: false, bypassrls: false, member_of: 0 });
  });

  it("every business table forces row-level security, with one strict policy, and has the company in every key", async () => {
    const tables = await asWorkerRole(null, async (db) =>
      (await db.query<{ table: string; enabled: boolean; forced: boolean; policies: { roles: string[]; cmd: string; permissive: string; qual: string | null; check: string | null }[]; pk: string[]; fks: string[][] }>(`
        select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
               coalesce((select json_agg(json_build_object('roles', p.roles, 'cmd', p.cmd, 'permissive', p.permissive, 'qual', p.qual, 'check', p.with_check))
                         from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname), '[]') as policies,
               (select array_agg(a.attname::text order by k.i) from pg_constraint pk
                  cross join unnest(pk.conkey) with ordinality k(attnum, i)
                  join pg_attribute a on a.attrelid = pk.conrelid and a.attnum = k.attnum
                where pk.conrelid = c.oid and pk.contype = 'p') as pk,
               coalesce((select json_agg((select json_agg(a.attname) from unnest(fk.conkey) k(attnum)
                                          join pg_attribute a on a.attrelid = fk.conrelid and a.attnum = k.attnum))
                         from pg_constraint fk where fk.conrelid = c.oid and fk.contype = 'f'), '[]') as fks
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1::text[])
        order by c.relname`, [BUSINESS_TABLES])).rows,
    );
    expect(tables).toHaveLength(BUSINESS_TABLES.length);
    const tenantRule = "(org_id = current_setting('app.tenant_id'::text, true))";
    for (const t of tables) {
      expect({ table: t.table, enabled: t.enabled, forced: t.forced }).toEqual({ table: t.table, enabled: true, forced: true });
      // Exactly one policy: permissive policies are OR-ed, so any second one could open the table.
      expect(t.policies, t.table).toEqual([{ roles: ["stockroom_app"], cmd: "ALL", permissive: "PERMISSIVE", qual: tenantRule, check: tenantRule }]);
      expect(t.pk[0], `${t.table} primary key`).toBe("org_id");
      for (const fk of t.fks) expect(fk, `${t.table} foreign key`).toContain("org_id");
    }
  });

  it("closes the gaps row-level security leaves: TRUNCATE, SECURITY DEFINER functions, views, other tables", async () => {
    const gaps = await asWorkerRole(null, async (db) => {
      const truncatable = await db.query<{ role: string; table: string }>(`
        select r.role, t.schemaname || '.' || t.tablename as table
        from pg_tables t
        cross join (values ('stockroom_app'), ((select tableowner from pg_tables where tablename = 'orders' and schemaname = 'public'))) r(role)
        where t.schemaname in ('public', 'staging')
          and has_table_privilege(r.role, format('%I.%I', t.schemaname, t.tablename), 'TRUNCATE')`);
      const definers = await db.query<{ fn: string }>(`
        select p.oid::regprocedure::text as fn
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')
          and has_function_privilege(current_user, p.oid, 'EXECUTE')`);
      const views = await db.query<{ view: string }>(`
        select n.nspname || '.' || c.relname as view
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('v', 'm') and n.nspname not in ('pg_catalog', 'information_schema')
          and has_table_privilege(current_user, c.oid, 'SELECT')
          and not (c.relkind = 'v' and coalesce('security_invoker=true' = any(c.reloptions), false))`);
      const readable = await db.query<{ table: string }>(`
        select t.schemaname || '.' || t.tablename as table
        from pg_tables t
        where t.schemaname not in ('pg_catalog', 'information_schema')
          and has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'SELECT')
        order by 1`);
      return { truncatable: truncatable.rows, definers: definers.rows, views: views.rows, readable: readable.rows.map((r) => r.table) };
    });
    expect(gaps.truncatable).toEqual([]);
    expect(gaps.definers).toEqual([]);
    expect(gaps.views).toEqual([]);
    // Plus the tenants catalog (step 7): read only, and only the caller's own row (test/tenancy/router.test.ts).
    expect(gaps.readable).toEqual([...BUSINESS_TABLES.map((t) => `public.${t}`), "public.company_playbooks", "public.company_settings", "public.tenants", "staging.flat_sales"].sort());
  });

  // ---------- 3. Table matrix ----------

  it("each table shows nothing with no company, and exactly each company's own rows", async () => {
    await withDb(appUrl, async (db) => {
      for (const table of BUSINESS_TABLES) {
        // No company, an empty one (a setting that was cleared), and an unknown one: nothing.
        for (const tenant of [null, "", "no-such-company"]) {
          expect(await inTenant(db, tenant, () => count(db, `select count(*)::int as n from ${table}`)), `${table} as ${JSON.stringify(tenant)}`).toBe(0);
        }
        for (const [who, signedIn] of [["a", a], ["b", b]] as const) {
          const [visible, foreign] = await inTenant(db, signedIn.orgId, async () => [
            await count(db, `select count(*)::int as n from ${table}`),
            await count(db, `select count(*)::int as n from ${table} where org_id <> $1`, [signedIn.orgId]),
          ]);
          expect({ table, who, visible, foreign }).toEqual({ table, who, visible: truth[who][table], foreign: 0 });
        }
      }
    });
  }, SLOW);

  it("refuses writes into another company, as company A", async () => {
    await asWorkerRole(a.orgId, async (db) => {
      // Inserting a row for B: WITH CHECK refuses it.
      await expect(
        db.query("insert into customers (org_id, name, email, city) values ($1, 'Sneaky', 'sneaky@example.com', 'Austin')", [b.orgId]),
      ).rejects.toThrow(/row-level security/);
    });
    await asWorkerRole(a.orgId, async (db) => {
      // Updating or deleting B's rows: USING hides them, so nothing changes (and no error tells A they exist).
      expect((await db.query("update customers set name = 'Renamed' where org_id = $1", [b.orgId])).rowCount).toBe(0);
      expect((await db.query("delete from order_items where org_id = $1", [b.orgId])).rowCount).toBe(0);
      // Moving one of A's rows into B: WITH CHECK refuses the new version.
      await expect(db.query("update customers set org_id = $1 where org_id = $2", [b.orgId, a.orgId])).rejects.toThrow(/row-level security/);
    });
    await asWorkerRole(a.orgId, async (db) => {
      // Pointing A's order at B's customer: the company is in the foreign key, so it can't link.
      const { rows: [bOnly] } = await withDb(ownerUrl, (owner) =>
        owner.query<{ customer_id: number }>("select customer_id from customers where org_id = $1 and email = $2", [b.orgId, B_ONLY.email]),
      );
      await expect(
        db.query("insert into orders (org_id, order_number, customer_id, order_date) values ($1, 'SO-99998', $2, current_date)", [a.orgId, bOnly!.customer_id]),
      ).rejects.toThrow(/foreign key/);
    });
    // And B's data is untouched.
    expect(await ownerCounts(ownerUrl, b.orgId)).toEqual(truth.b);
  });

  it("one pooled connection, alternating companies, never carries a company over", async () => {
    await withDb(appUrl, async (db) => {
      for (let i = 0; i < 40; i++) {
        const [who, signedIn] = i % 2 === 0 ? (["a", a] as const) : (["b", b] as const);
        await db.query("begin");
        await db.query("select set_config('app.tenant_id', $1, true)", [signedIn.orgId]);
        expect(await count(db, "select count(*)::int as n from customers")).toBe(truth[who].customers);
        await db.query("commit");
        // After COMMIT the same connection, the way Hyperdrive would hand it to
        // the next request, has no company left: it sees nothing.
        expect(await count(db, "select count(*)::int as n from customers")).toBe(0);
      }
    });
  }, SLOW);

  // ---------- 4. Tool matrix ----------

  const outputs: Record<"a" | "b", string[]> = { a: [], b: [] };
  const call = async (who: "a" | "b", name: string, args: Record<string, unknown> = {}) => {
    const res = await callTool((who === "a" ? a : b).token, name, args);
    outputs[who].push(JSON.stringify(res.result));
    return res.result!;
  };

  it("describe_schema, list_orders and get_sales_summary count only the caller's rows", async () => {
    for (const who of ["a", "b"] as const) {
      const schema = await call(who, "describe_schema");
      const counts = Object.fromEntries((schema.structuredContent!.tables as { name: string; rowsInYourCompany: number }[]).map((t) => [t.name, t.rowsInYourCompany]));
      // describe_schema covers the five sales tables; the policy tables (step 8) are reached through the search tools,
      // the import tables (step 12) through get_import_status, and reports (step 13) through get_report_status.
      const salesTruth = Object.fromEntries(Object.entries(truth[who]).filter(([table]) => !table.startsWith("policy_") && !table.startsWith("import") && table !== "reports" && !table.endsWith("events")));
      expect(counts).toEqual(salesTruth);

      const orders = await call(who, "list_orders", { limit: 50 });
      expect(orders.structuredContent!.total_matching).toBe(truth[who].orders);

      const summary = await call(who, "get_sales_summary", { group_by: "customer", limit: 50 });
      expect((summary.structuredContent!.totals as { orders: number }).orders).toBe(truth[who].orders);
    }
  }, SLOW);

  it("answer_business_question and compare_designs answer from the caller's rows only", async () => {
    for (const who of ["a", "b"] as const) {
      for (const question of QUESTION_NAMES) await call(who, "answer_business_question", { question, limit: 25 });
      const cities = await call(who, "compare_designs", { comparison: "customer_cities" });
      const customers = (cities.structuredContent!.normalized as { customer: string }[]).map((c) => c.customer);
      expect(customers.length).toBe(truth[who].customers);
    }
    // B's own customer is in B's answers and nowhere in A's.
    expect(outputs.b.join("\n")).toContain(B_ONLY.name);
    expect(outputs.a.join("\n")).not.toContain(B_ONLY.name);
  }, SLOW);

  it("create_order says the same \"not found\" for another company's customer as for one that doesn't exist", async () => {
    // Not collected into outputs.a: these replies repeat the email A itself typed.
    const theirs = (await callTool(a.token, "create_order", { customer: B_ONLY.email, items: [{ product: "Phone Case", quantity: 1 }] })).result!;
    const nobody = (await callTool(a.token, "create_order", { customer: "nobody-at-all@nowhere.example", items: [{ product: "Phone Case", quantity: 1 }] })).result!;
    expect(theirs.isError).toBe(true);
    const text = (r: typeof theirs, value: string) => r.content![0]!.text!.replace(value, "<customer>");
    expect(text(theirs, B_ONLY.email)).toBe(text(nobody, "nobody-at-all@nowhere.example"));
    expect(await ownerCounts(ownerUrl, a.orgId)).toEqual(truth.a);
  });

  it("keeps 20 concurrent pairs of calls from A and B apart", async () => {
    const pairs = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const [ra, rb] = await Promise.all([callTool(a.token, "list_orders", { limit: 1 }), callTool(b.token, "describe_schema", { table: "customers" })]);
        return [
          ra.result!.structuredContent!.total_matching,
          (rb.result!.structuredContent!.tables as { rowsInYourCompany: number }[])[0]!.rowsInYourCompany,
        ];
      }),
    );
    for (const [ordersOfA, customersOfB] of pairs) {
      expect(ordersOfA).toBe(truth.a.orders);
      expect(customersOfB).toBe(truth.b.customers);
    }
  }, SLOW);

  it("A's answers never contained anything of B's", () => {
    expect(outputs.a.length).toBeGreaterThan(0);
    for (const text of outputs.a) {
      expect(text).not.toContain(b.orgId);
      expect(text).not.toContain(B_ONLY.email);
    }
  });
});
