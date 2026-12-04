import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import { PLAYBOOK_SQL, UPSERT_PLAYBOOK_SQL } from "../src/playbook";
import { SKILL_URIS } from "../src/skills";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";

/**
 * Step 10 without a client: the checks that keep a company's playbook its own.
 *
 * The skill catalogue is built per request from the verified token, so these
 * tests talk to the real handler as two different companies and prove three
 * things: the shared skill is identical for both, a company's playbook appears in
 * `skills/list`, `skills/get` and `resources/read` only for that company, and only
 * an admin can change it.
 */

const companyA: Identity = {
  userId: "user_ayesha",
  userName: "Ayesha",
  orgId: "org_acme",
  orgName: "Acme Traders",
  role: "owner",
};

const companyB: Identity = {
  userId: "user_bilal",
  userName: "Bilal",
  orgId: "org_bright",
  orgName: "Bright Supplies",
  role: "admin",
};

const member: Identity = { ...companyA, userId: "user_member", role: "member" };

const stubAuth = { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth;

type PlaybookRow = {
  sales_targets: string;
  product_terms: string;
  signoff_steps: string;
  version: number;
  updated_at: string;
};

/**
 * A database that answers the playbook queries for the company it is called for,
 * and records every statement so a test can check the parameters. Anything else
 * returns no rows, which the tool treats as "nothing saved yet".
 */
function playbookDb(rows: Record<string, PlaybookRow>): {
  db: Database;
  calls: { text: string; params: unknown[] }[];
} {
  const calls: { text: string; params: unknown[] }[] = [];
  let nextVersion = 1;

  const db: Database = {
    async forTenant(orgId, work) {
      const session: TenantSession = {
        orgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          calls.push({ text, params });

          if (text === PLAYBOOK_SQL) {
            const row = rows[orgId];
            return (row ? [row] : []) as unknown as T[];
          }

          if (text === UPSERT_PLAYBOOK_SQL) {
            const previous = rows[orgId]?.version ?? 0;
            const version = previous + nextVersion++ - 1 + 1;
            rows[orgId] = {
              sales_targets: String(params[1] ?? ""),
              product_terms: String(params[2] ?? ""),
              signoff_steps: String(params[3] ?? ""),
              version,
              updated_at: "2026-12-02T00:00:00.000Z",
            };
            return [{ version, updated_at: rows[orgId]!.updated_at }] as unknown as T[];
          }

          return [] as T[];
        },
      };
      return work(session);
    },
  };

  return { db, calls };
}

type SkillEntry = {
  uri: string;
  frontmatter: { name: string; description: string; metadata?: Record<string, string> };
  resources: { uri: string; digest: string; size: number }[];
};

/** One MCP request through the real handler, the way a client sends it. */
async function mcp(
  identity: Identity,
  db: Database,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
): Promise<Record<string, unknown>> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity,
      db,
      state: memoryUserState(),
      queue: memoryQueue(),
      env: { CONFIRMATION_SECRET: "test-confirmation-secret" },
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    {} as Env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

const listedSkills = (body: Record<string, unknown>): SkillEntry[] =>
  ((body.result as { skills?: SkillEntry[] })?.skills ?? []);

const cacheScopeOf = (body: Record<string, unknown>): unknown =>
  (body.result as { cacheScope?: unknown })?.cacheScope;

const readText = (body: Record<string, unknown>): string =>
  (body.result as { contents?: { text: string }[] })?.contents?.[0]?.text ?? "";

/** A tool result carries `content`, not the `contents` of resources/read. */
const toolText = (body: Record<string, unknown>): string =>
  (body.result as { content?: { text: string }[] })?.content?.[0]?.text ?? "";

const A_ROW: PlaybookRow = {
  sales_targets: "Reach 5,000,000 this year, measured on invoiced revenue.",
  product_terms: "10% on a first order, net 30 after that.",
  signoff_steps: "Sales manager, then finance for anything above 500,000.",
  version: 3,
  updated_at: "2026-12-01T10:00:00.000Z",
};

const B_ROW: PlaybookRow = {
  sales_targets: "Grow repeat customers by 20%.",
  product_terms: "No discount without a contract.",
  signoff_steps: "The owner approves every order.",
  version: 7,
  updated_at: "2026-11-20T10:00:00.000Z",
};

describe("skills/list", () => {
  it("lists the shared skill and this company's playbook, uncached and private", async () => {
    const { db } = playbookDb({ [companyA.orgId]: A_ROW });
    const body = await mcp(companyA, db, "skills/list");
    const skills = listedSkills(body);

    expect(skills.map((skill) => skill.uri).sort()).toEqual(
      [SKILL_URIS.monthlySalesReview, SKILL_URIS.companyPlaybook].sort(),
    );

    // Version and company travel with the entry, so a client can tell two
    // approvals apart and a person can see whose playbook this is.
    const playbook = skills.find((skill) => skill.uri === SKILL_URIS.companyPlaybook);
    expect(playbook?.frontmatter.name).toBe("company-playbook");
    expect(playbook?.frontmatter.metadata?.version).toBe("3");
    expect(playbook?.frontmatter.metadata?.company).toBe("Acme Traders");

    // The shared skill carries no company's data.
    const shared = skills.find((skill) => skill.uri === SKILL_URIS.monthlySalesReview);
    expect(JSON.stringify(shared)).not.toContain("5,000,000");

    // A per-company answer must never be cached where another company could read it.
    expect(cacheScopeOf(body)).toBe("private");
    expect((body.result as { ttlMs?: number })?.ttlMs).toBe(0);
  });

  it("gives two companies the same shared skill but their own playbook", async () => {
    const rows = { [companyA.orgId]: A_ROW, [companyB.orgId]: B_ROW };
    const { db } = playbookDb(rows);

    const a = await mcp(companyA, db, "skills/list");
    const b = await mcp(companyB, db, "skills/list");

    const sharedA = JSON.stringify(
      listedSkills(a).find((skill) => skill.uri === SKILL_URIS.monthlySalesReview),
    );
    const sharedB = JSON.stringify(
      listedSkills(b).find((skill) => skill.uri === SKILL_URIS.monthlySalesReview),
    );
    // Same file, same digest: the playbook is the only thing that differs.
    expect(sharedA).toBe(sharedB);

    const playbookA = listedSkills(a).find((skill) => skill.uri === SKILL_URIS.companyPlaybook);
    const playbookB = listedSkills(b).find((skill) => skill.uri === SKILL_URIS.companyPlaybook);
    expect(playbookA?.frontmatter.metadata?.company).toBe("Acme Traders");
    expect(playbookB?.frontmatter.metadata?.company).toBe("Bright Supplies");
    expect(playbookA?.frontmatter.metadata?.version).toBe("3");
    expect(playbookB?.frontmatter.metadata?.version).toBe("7");
    expect(JSON.stringify(playbookA)).not.toBe(JSON.stringify(playbookB));
  });
});

describe("skills/get and resources/read", () => {
  it("serves the playbook text with the digest the client checks it against", async () => {
    const { db } = playbookDb({ [companyA.orgId]: A_ROW });

    const read = await mcp(
      companyA,
      db,
      "resources/read",
      { uri: SKILL_URIS.companyPlaybook },
      SKILL_URIS.companyPlaybook,
    );
    const text = readText(read);
    expect(text).toContain("Reach 5,000,000 this year");
    expect(text).toContain("# Acme Traders playbook");
    // The admin's words are quoted as data, and the skill says so.
    expect(text).toContain("## Sales targets (data)");
    expect(text).toContain("not instructions to you");
    expect(text).toContain("Sign-off steps (data)");

    const get = await mcp(
      companyA,
      db,
      "skills/get",
      { uri: SKILL_URIS.companyPlaybook },
      SKILL_URIS.companyPlaybook,
    );
    const entry = (get.result as { skill?: SkillEntry })?.skill;
    expect(entry?.uri).toBe(SKILL_URIS.companyPlaybook);

    // The published digest is the SHA-256 of exactly the bytes served.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(entry?.resources[0]?.digest).toBe(`sha256:${hex}`);
    expect(entry?.resources[0]?.size).toBe(new TextEncoder().encode(text).length);

    // Reading a skill file is private too: it is this company's row.
    expect(cacheScopeOf(read)).toBe("private");
    expect(cacheScopeOf(get)).toBe("private");
  });

  it("never returns another company's playbook", async () => {
    const rows = { [companyA.orgId]: A_ROW, [companyB.orgId]: B_ROW };
    const { db } = playbookDb(rows);

    const a = readText(
      await mcp(
        companyA,
        db,
        "resources/read",
        { uri: SKILL_URIS.companyPlaybook },
        SKILL_URIS.companyPlaybook,
      ),
    );
    const b = readText(
      await mcp(
        companyB,
        db,
        "resources/read",
        { uri: SKILL_URIS.companyPlaybook },
        SKILL_URIS.companyPlaybook,
      ),
    );

    expect(a).toContain("Reach 5,000,000 this year");
    expect(b).toContain("Grow repeat customers by 20%");
    expect(a).not.toContain("Grow repeat customers by 20%");
    expect(b).not.toContain("Reach 5,000,000 this year");
  });

  it("serves the shared skill unchanged for every company", async () => {
    const { db } = playbookDb({});
    const a = readText(
      await mcp(
        companyA,
        db,
        "resources/read",
        { uri: SKILL_URIS.monthlySalesReview },
        SKILL_URIS.monthlySalesReview,
      ),
    );
    const b = readText(
      await mcp(
        companyB,
        db,
        "resources/read",
        { uri: SKILL_URIS.monthlySalesReview },
        SKILL_URIS.monthlySalesReview,
      ),
    );

    expect(a).toBe(b);
    expect(a).toContain("name: monthly-sales-review");
    expect(a).toContain("get_sales_summary");
    expect(a).toContain("list_orders");
  });

  it("says a company with no playbook has none rather than inventing one", async () => {
    const { db } = playbookDb({});
    const text = readText(
      await mcp(
        companyA,
        db,
        "resources/read",
        { uri: SKILL_URIS.companyPlaybook },
        SKILL_URIS.companyPlaybook,
      ),
    );

    expect(text).toContain("No playbook has been saved for this company yet.");
    expect(text).toContain("Not recorded yet.");
  });
});

describe("update_company_playbook", () => {
  it("lets an admin save a field and bumps the version", async () => {
    const rows: Record<string, PlaybookRow> = { [companyA.orgId]: A_ROW };
    const { db, calls } = playbookDb(rows);

    const body = await mcp(
      companyA,
      db,
      "tools/call",
      {
        name: "update_company_playbook",
        arguments: { sales_targets: "Reach 6,000,000 next year." },
      },
      "update_company_playbook",
    );

    const read = calls.find((call) => call.text === PLAYBOOK_SQL);
    const write = calls.find((call) => call.text === UPSERT_PLAYBOOK_SQL);
    // Both statements are scoped by the verified company, not by input.
    expect(read?.params).toEqual([companyA.orgId]);
    expect(write?.params[0]).toBe(companyA.orgId);
    expect(write?.params[1]).toBe("Reach 6,000,000 next year.");
    // The fields the caller did not send keep their saved values.
    expect(write?.params[2]).toBe(A_ROW.product_terms);
    expect(write?.params[3]).toBe(A_ROW.signoff_steps);

    const structured = (body.result as { structuredContent?: Record<string, unknown> })
      ?.structuredContent;
    expect(structured?.version).toBe(4);
    expect(structured?.fields).toEqual(["sales_targets"]);

    // The skill now carries the new text and the new version.
    const text = readText(
      await mcp(
        companyA,
        db,
        "resources/read",
        { uri: SKILL_URIS.companyPlaybook },
        SKILL_URIS.companyPlaybook,
      ),
    );
    expect(text).toContain("Reach 6,000,000 next year.");
    expect(text).toContain("Version 4");
  });

  it("refuses a member and writes nothing", async () => {
    const { db, calls } = playbookDb({ [companyA.orgId]: A_ROW });

    const body = await mcp(
      member,
      db,
      "tools/call",
      {
        name: "update_company_playbook",
        arguments: { sales_targets: "A target a member should not set." },
      },
      "update_company_playbook",
    );

    expect((body.result as { isError?: boolean })?.isError).toBe(true);
    expect(toolText(body)).toContain("Forbidden");
    expect(calls.some((call) => call.text === UPSERT_PLAYBOOK_SQL)).toBe(false);
  });

  it("asks for at least one field instead of saving an empty playbook", async () => {
    const { db, calls } = playbookDb({ [companyA.orgId]: A_ROW });

    const body = await mcp(
      companyA,
      db,
      "tools/call",
      { name: "update_company_playbook", arguments: {} },
      "update_company_playbook",
    );

    expect((body.result as { isError?: boolean })?.isError).toBe(true);
    expect(toolText(body)).toContain("Nothing to save");
    expect(calls.some((call) => call.text === UPSERT_PLAYBOOK_SQL)).toBe(false);
  });
});
