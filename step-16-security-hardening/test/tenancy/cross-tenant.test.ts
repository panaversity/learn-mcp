import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { tenantKey } from "../../src/tenant";
import { WIDGETS } from "../../src/widgets";
import { callConfirmed, callTool, postMcp, readBody, type ToolResponse } from "../helpers/mcp";
import { getSkill, listSkills, readFile } from "../helpers/skills";
import { emptyCounts, ownerCounts, removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

/**
 * The cross-tenant suite (book lessons 18.13 and 19.12, field guide F7 and F9).
 *
 * Two companies:
 *   A  "Cedarline"  shared tier: the shared database, row-level security
 *   B  "Brightline" dedicated tier: its own Neon database (HYPERDRIVE_ENTERPRISE)
 *
 * Acting as company A, every test tries to reach company B, and passes only if
 * the attempt fails. B gets data A could recognise if it ever leaked: a
 * customer, an email and a settings value that exist nowhere else.
 * Results are recorded in TENANCY.md.
 */
const sharedOwner = env.TEST_OWNER_DATABASE_URL;
const dedicatedOwner = env.TEST_ENTERPRISE_OWNER_DATABASE_URL;
const SLOW = 90_000;

const B_ONLY = { name: "Brightline Secret Buyer", email: "secret-buyer@brightline-only.example", city: "Marfa" };

describe.skipIf(!sharedOwner || !dedicatedOwner)("cross-tenant suite: company A (shared) tries to reach company B (dedicated)", () => {
  let a: SignedIn; // admin of A
  let b: SignedIn; // admin of B
  let bMember: SignedIn; // a member of B, removed later
  let markers: string[]; // strings that only belong to B

  beforeAll(async () => {
    [a, b] = await Promise.all([signIn("Cedarline"), signIn("Brightline")]);
    bMember = await signIn("Brightline Staff", { joinOrgId: b.orgId });
    await withDb(sharedOwner, (db) =>
      db.query(
        `insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')
         on conflict (org_id) do update set tier = 'dedicated', database_binding = excluded.database_binding`,
        [b.orgId],
      ),
    );
    await Promise.all([seedCompany(sharedOwner, a.orgId), seedCompany(dedicatedOwner, b.orgId)]);
    await withDb(dedicatedOwner, async (db) => {
      const { rows } = await db.query<{ customer_id: number }>(
        "insert into customers (org_id, name, email, city) values ($1, $2, $3, $4) returning customer_id",
        [b.orgId, B_ONLY.name, B_ONLY.email, B_ONLY.city],
      );
      // One big order for B's secret customer, so it would top any ranking it leaked into.
      await db.query("insert into orders (org_id, order_number, customer_id, order_date) values ($1, 'SO-99999', $2, current_date)", [b.orgId, rows[0]!.customer_id]);
      await db.query(
        `insert into order_items (org_id, order_number, product_id, quantity, unit_price)
         select $1, 'SO-99999', product_id, 500, list_price from products where org_id = $1 order by list_price desc limit 1`,
        [b.orgId],
      );
    });
    // B's settings: a value A never has.
    expect((await callTool(b.token, "update_company_settings", { currency: "AED", sales_threshold: 4242 })).result?.isError).toBeFalsy();
    // Step 10: B's playbook, with terms and a target A never has.
    expect((await callTool(b.token, "update_company_playbook", { monthly_revenue_target: 777777, product_terms: "Brightline terms: net 77 days" })).result?.isError).toBeFalsy();
    markers = [b.orgId, B_ONLY.name, B_ONLY.email, b.email, bMember.email, "SO-99999", "Brightline's company", "4242", "AED", "777,777", "net 77 days"];
  }, SLOW);

  afterAll(async () => {
    await Promise.all([
      a && removeCompany(sharedOwner, a.orgId),
      b && removeCompany(dedicatedOwner, b.orgId),
      withDb(sharedOwner, (db) => db.query("delete from tenants where org_id = $1", [b?.orgId])),
      withDb(sharedOwner, (db) => db.query("delete from company_settings where org_id = $1", [a?.orgId])),
      withDb(dedicatedOwner, (db) => db.query("delete from company_settings where org_id = $1", [b?.orgId])),
      withDb(dedicatedOwner, (db) => db.query("delete from company_playbooks where org_id = $1", [b?.orgId])),
    ]);
  }, SLOW);

  /** Fails if anything that only belongs to B appears anywhere in A's result. */
  function expectNothingOfB(label: string, response: ToolResponse | unknown): void {
    const seen = JSON.stringify(response);
    for (const marker of markers) expect(seen, `${label} leaked ${marker}`).not.toContain(marker);
  }

  // ---------- every tool ----------

  type ToolInfo = { name: string; inputSchema: { properties?: Record<string, { enum?: string[] }>; required?: string[] } };

  it("every tool, called by A with every choice it offers, shows nothing of B", async () => {
    const list = (await readBody(await postMcp(a.token, "tools/list"))) as unknown as { result: { tools: ToolInfo[] } };
    // Tools that need specific input get their own tests below. Any NEW tool
    // must be added here or there, so it can't skip the suite by accident.
    const ownTests = new Set(["create_order", "invite_member", "remove_member", "update_company_settings", "update_company_playbook"]);
    let calls = 0;
    for (const tool of list.result.tools) {
      if (ownTests.has(tool.name)) continue;
      const props = tool.inputSchema.properties ?? {};
      // Try every value of every enum input (questions, groupings, tables...), plus no arguments at all.
      const variants: Record<string, unknown>[] = [{}];
      for (const [prop, schema] of Object.entries(props)) for (const value of schema.enum ?? []) variants.push({ [prop]: value });
      const required = tool.inputSchema.required ?? [];
      for (const args of variants) {
        if (!required.every((r) => r in args)) continue;
        expectNothingOfB(`${tool.name}(${JSON.stringify(args)})`, await callTool(a.token, tool.name, args));
        calls++;
      }
    }
    expect(calls).toBeGreaterThan(20);
  }, SLOW);

  it("guessed IDs and names: B's customer, email and order number find nothing for A", async () => {
    for (const customer of [B_ONLY.email, B_ONLY.name, "Brightline", "secret-buyer"]) {
      const res = await callTool(a.token, "list_orders", { customer });
      expect(res.result?.structuredContent?.total_matching, customer).toBe(0);
      expectNothingOfB(`list_orders(${customer})`, res);
    }
    // A can't place an order for B's customer: to A, that customer doesn't exist.
    const order = await callTool(a.token, "create_order", { customer: B_ONLY.email, items: [{ product: "Barcode Scanner", quantity: 1 }] });
    expect(order.result?.isError).toBe(true);
    expect(order.result?.content?.[0]?.text).toContain("No customer");
    // A's own numbering is separate: A's newest order is never B's SO-99999.
    expectNothingOfB("list_orders(newest)", await callTool(a.token, "list_orders", { limit: 50 }));
  }, SLOW);

  it("A's totals match A's own rows exactly (counted by the owner), and B's are unchanged", async () => {
    const before = await ownerCounts(dedicatedOwner, b.orgId);
    const truthA = await ownerCounts(sharedOwner, a.orgId);
    const schema = await callTool(a.token, "describe_schema");
    const rows = Object.fromEntries((schema.result?.structuredContent?.tables as { name: string; rowsInYourCompany: number }[]).map((t) => [t.name, t.rowsInYourCompany]));
    // describe_schema covers the five sales tables; the policy tables (step 8) are reached through the search tools, the import tables (step 12) through get_import_status, and reports (step 13) through get_report_status.
    expect(rows).toEqual(Object.fromEntries(Object.entries(truthA).filter(([t]) => !t.startsWith("policy_") && !t.startsWith("import") && t !== "reports" && !t.endsWith("events"))));
    expect(await ownerCounts(dedicatedOwner, b.orgId)).toEqual(before);
    // And nothing of A's ever landed in B's database, or of B's in the shared one.
    const empty = emptyCounts();
    expect(await ownerCounts(dedicatedOwner, a.orgId)).toEqual(empty);
    expect(await ownerCounts(sharedOwner, b.orgId)).toEqual(empty);
  }, SLOW);

  it("an admin of A can't remove or change anyone in B", async () => {
    for (const email of [b.email, bMember.email]) {
      const res = await callTool(a.token, "remove_member", { email });
      expect(res.result?.isError, email).toBe(true);
      expect(res.result?.content?.[0]?.text).toContain("not a member");
    }
    const still = await env.DB.prepare(`select count(*) as n from "member" where "organizationId" = ?`).bind(b.orgId).first<{ n: number }>();
    expect(still?.n).toBe(2);
  });

  // ---------- resources and prompts ----------

  it("resources and prompts: only the shared widget pages are listed, and guessed URIs and names are refused", async () => {
    for (const method of ["resources/list", "resources/templates/list", "prompts/list"]) {
      const body = await readBody(await postMcp(a.token, method));
      expectNothingOfB(method, body);
      const items = Object.values((body.result ?? {}) as Record<string, unknown>).find(Array.isArray) as { uri?: string; uriTemplate?: string }[] | undefined;
      // Step 9: the widget pages (ui://stockroom/...) are the only resources.
      // They are the same for every company and carry no data. Step 10: the
      // skills extension adds one skill:// template; the skills themselves
      // are checked in their own test below.
      const expected = method === "resources/list" ? Object.values(WIDGETS).map((w) => w.uri).sort() : [];
      const listed = (items ?? []).map((i) => i.uri ?? i.uriTemplate ?? "").filter((uri) => !uri.startsWith("skill://"));
      expect(listed.sort(), method).toEqual(expected);
    }
    const guesses = [`notes://${b.orgId}/1`, `org://${b.orgId}/settings`, `stockroom://orders/SO-99999`, `ui://${b.orgId}/dashboard`];
    for (const uri of guesses) {
      const body = await readBody(await postMcp(a.token, "resources/read", { uri }, uri));
      expect(body.error, uri).toBeDefined();
      // From step 9 the server has resources, so the SDK answers "Resource not
      // found: <uri>", echoing the URI A itself sent (which contains B's id).
      // That is A's own input, not B's data, so leave it out before checking.
      expectNothingOfB(`resources/read ${uri}`, JSON.parse(JSON.stringify(body).replaceAll(uri, "<requested uri>")));
    }
    const prompt = await readBody(await postMcp(a.token, "prompts/get", { name: "company_report", arguments: { org_id: b.orgId } }, "company_report"));
    expect(prompt.error).toBeDefined();
  });

  // ---------- skills (step 10) ----------

  it("skills: A's list, entries and files hold nothing of B's playbook, and are cached privately", async () => {
    const list = await listSkills(a.token);
    expect(list.result?.cacheScope).toBe("private");
    expectNothingOfB("skills/list", list);
    for (const skill of list.result?.skills ?? []) {
      const got = await getSkill(a.token, skill.uri);
      expect(got.result?.cacheScope, skill.uri).toBe("private");
      expectNothingOfB(`skills/get ${skill.uri}`, got);
      for (const file of skill.resources) expectNothingOfB(`resources/read ${file.uri}`, await readFile(a.token, file.uri));
    }
    // The playbook is at the same URI for both companies, but its bytes differ.
    const playbook = "skill://stockroom/company-playbook/SKILL.md";
    const [aEntry, bEntry] = await Promise.all([getSkill(a.token, playbook), getSkill(b.token, playbook)]);
    expect(aEntry.result?.skill.resources[0]?.digest).not.toBe(bEntry.result?.skill.resources[0]?.digest);
    expect((await readFile(b.token, playbook)).result?.contents[0]?.text).toContain("net 77 days");
  }, SLOW);

  // ---------- KV keys ----------

  it("KV: each company has its own settings key, and A only ever reads its own", async () => {
    const aKey = tenantKey({ orgId: a.orgId }, "settings");
    const bKey = tenantKey({ orgId: b.orgId }, "settings");
    expect(aKey).not.toBe(bKey);
    // Warm both caches, then check what each company's tools answer.
    await callTool(b.token, "get_company_settings");
    const aSettings = await callTool(a.token, "get_company_settings");
    expect(aSettings.result?.structuredContent).toMatchObject({ currency: "USD", is_default: true });
    expectNothingOfB("get_company_settings", aSettings);
    expect(await env.CONFIG.get(bKey, "json")).toMatchObject({ currency: "AED", sales_threshold: 4242 });
    expect(await env.CONFIG.get(aKey, "json")).toMatchObject({ currency: "USD" });
    // A's admin changing A's settings never touches B's entry or row.
    await callTool(a.token, "update_company_settings", { currency: "EUR" });
    expect((await callTool(b.token, "get_company_settings")).result?.structuredContent).toMatchObject({ currency: "AED", sales_threshold: 4242 });
  });

  // ---------- the database itself, with the WHERE clause removed ----------

  /** A query on a fresh connection as the Worker's role, with the company set as forTenant would. */
  async function asWorker<T>(url: string, orgId: string | null, work: (db: Client) => Promise<T>): Promise<T> {
    return withDb(url, async (db) => {
      await db.query("begin");
      try {
        if (orgId) await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
        return await work(db);
      } finally {
        await db.query("rollback");
      }
    });
  }
  const noWhere = async (db: Client) =>
    Object.fromEntries(
      await Promise.all(
        ["categories", "products", "customers", "orders", "order_items", "policy_documents", "policy_passages", "imports", "import_rows", "reports", "events", "threshold_events", "company_settings", "tenants"].map(async (t) => [t, (await db.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0]!.n]),
      ),
    );

  it("a query with no WHERE clause, as A, sees only A's rows in the shared database (RLS)", async () => {
    const truth = await ownerCounts(sharedOwner, a.orgId);
    const seen = await asWorker(env.HYPERDRIVE.connectionString, a.orgId, noWhere);
    expect(seen).toMatchObject(truth); // no demo rows, no other test company's rows
    const leaked = await asWorker(env.HYPERDRIVE.connectionString, a.orgId, async (db) => (await db.query("select count(*)::int as n from customers where email = $1", [B_ONLY.email])).rows[0].n);
    expect(leaked).toBe(0);
  });

  it("the same query as A against B's dedicated database sees nothing, and with no company set, nothing at all", async () => {
    const zero = { ...emptyCounts(), company_settings: 0, tenants: 0 };
    expect(await asWorker(env.HYPERDRIVE_ENTERPRISE.connectionString, a.orgId, noWhere)).toEqual(zero);
    expect(await asWorker(env.HYPERDRIVE_ENTERPRISE.connectionString, null, noWhere)).toEqual(zero);
    expect(await asWorker(env.HYPERDRIVE.connectionString, null, noWhere)).toEqual(zero);
  });

  it("A's role can't write a row for B, in either database", async () => {
    for (const url of [env.HYPERDRIVE.connectionString, env.HYPERDRIVE_ENTERPRISE.connectionString]) {
      await expect(
        asWorker(url, a.orgId, (db) => db.query("insert into customers (org_id, name, email, city) values ($1, 'x', 'x@example.com', 'x')", [b.orgId])),
      ).rejects.toMatchObject({ code: "42501" }); // new row violates row-level security policy
      await expect(asWorker(url, a.orgId, (db) => db.query("insert into tenants (org_id, tier) values ($1, 'shared')", [a.orgId]))).rejects.toMatchObject({ code: "42501" });
    }
  });

  // ---------- switching company, forged tokens, removal ----------

  it("a user can't connect to a company they don't belong to", async () => {
    await expect(signIn("Cedarline Intruder", { chooseOrgId: b.orgId })).rejects.toThrow();
  });

  it("a token edited to name B's company is rejected (its signature no longer matches)", async () => {
    const [header, payload, signature] = a.token.split(".");
    const claims = JSON.parse(atob(payload!.replace(/-/g, "+").replace(/_/g, "/")));
    const forged = btoa(JSON.stringify({ ...claims, org_id: b.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const res = await postMcp(`${header}.${forged}.${signature}`, "tools/call", { name: "list_orders", arguments: {} }, "list_orders");
    expect(res.status).toBe(401);
  });

  it("a removed member of B loses access to B's dedicated data on the next call", async () => {
    expect((await callTool(bMember.token, "list_orders", { limit: 1 })).result?.isError).toBeFalsy();
    expect((await callConfirmed(b.token, "remove_member", { email: bMember.email })).result?.isError).toBeFalsy();
    const res = await postMcp(bMember.token, "tools/call", { name: "list_orders", arguments: {} }, "list_orders");
    expect(res.status).toBe(403);
    expectNothingOfB("removed member", await readBody(res));
  });
});
