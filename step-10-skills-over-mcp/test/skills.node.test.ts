import { describe, expect, it } from "vitest";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { createSkillSource, registerSkills } from "../src/skills.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import type { TenantRouter } from "../src/tenant/router.js";
import type { Skill, SkillReadResult } from "@modelcontextprotocol/server/ext/skills";

const companyA: TenantContext = { orgId: "org-a", userId: "user-a", role: "admin", tier: "shared" };
const companyB: TenantContext = { orgId: "org-b", userId: "user-b", role: "member", tier: "shared" };

function readText(result: SkillReadResult | undefined): string | undefined {
  return result && "text" in result ? result.text : undefined;
}
function fileDigest(skill: Skill | undefined): string | undefined {
  if (!skill || skill.resources === "dynamic") return undefined;
  const file = skill.resources[0];
  return typeof file === "string" ? undefined : file?.digest;
}

function fixture() {
  const playbooks: Record<string, { sales_targets: string; product_terms: string; signoff_steps: string }> = {
    "org-a": { sales_targets: "Target A: 12%", product_terms: "Terms A", signoff_steps: "Manager A" },
    "org-b": { sales_targets: "Target B: 4%", product_terms: "Terms B", signoff_steps: "Manager B" },
  };
  const routed: string[] = [];
  const router = {
    async forTenant<T>(ctx: TenantContext, fn: (db: { query(sql: string, params: unknown[]): Promise<{ rows: unknown[] }> }) => Promise<T>) {
      routed.push(ctx.orgId);
      return fn({ query: async (_sql, params) => ({ rows: [playbooks[String(params[0])] ?? undefined].filter(Boolean) }) });
    },
  } as unknown as TenantRouter;
  return { playbooks, routed, router };
}

describe("Skills over MCP tenant isolation", () => {
  it("lists the shared skill and only the caller's playbook; reads use current tenant data", async () => {
    const f = fixture();
    let caller: TenantContext | null = companyA;
    const source = await createSkillSource(f.router, () => caller);
    const aList = await source.list({}, {} as ServerContext);

    expect(aList.skills.map((skill) => skill.frontmatter.name)).toEqual(["monthly-sales-review", "company-playbook"]);
    const shared = await source.read(aList.skills[0].uri, {} as ServerContext);
    expect(readText(shared)).toContain("shared, no company data");
    expect(readText(shared)).not.toContain("Target A");
    const aRead = await source.read(aList.skills[1].uri, {} as ServerContext);
    expect(readText(aRead)).toContain("Target A: 12%");
    expect(readText(aRead)).not.toContain("Target B");

    caller = companyB;
    const bList = await source.list({}, {} as ServerContext);
    const bRead = await source.read(bList.skills[1].uri, {} as ServerContext);
    expect(readText(bRead)).toContain("Target B: 4%");
    expect(readText(bRead)).not.toContain("Target A");
    expect(f.routed).toEqual(["org-a", "org-a", "org-b", "org-b"]);
  });

  it("keeps company skills unavailable without a caller and regenerates their digest after edits", async () => {
    const f = fixture();
    let caller: TenantContext | null = companyA;
    const source = await createSkillSource(f.router, () => caller);
    const a = await source.list({}, {} as ServerContext);
    const aEntry = a.skills.find((skill) => skill.frontmatter.name === "company-playbook")!;
    const before = await source.get(aEntry.uri, {} as ServerContext);
    expect(fileDigest(before)).toBeTruthy();

    f.playbooks["org-a"].sales_targets = "Target A revised";
    const after = await source.get(aEntry.uri, {} as ServerContext);
    expect(fileDigest(after)).not.toBe(fileDigest(before));
    expect(readText(await source.read(aEntry.uri, {} as ServerContext))).toContain("Target A revised");

    caller = null;
    expect((await source.list({}, {} as ServerContext)).skills.map((skill) => skill.frontmatter.name)).toEqual(["monthly-sales-review"]);
    expect(await source.get(aEntry.uri, {} as ServerContext)).toBeUndefined();
    expect(await source.read(aEntry.uri, {} as ServerContext)).toBeUndefined();
  });

  it("refuses playbook updates for a current member role", async () => {
    const f = fixture();
    const authDb = {
      prepare: () => ({ bind: () => ({ first: async () => ({ id: "m1", organizationId: "org-b", userId: "user-b", role: "member", createdAt: "now" }) }) }),
    } as unknown as D1Database;
    const server = new (await import("@modelcontextprotocol/server")).McpServer({ name: "skills-test", version: "1" });
    await registerSkills(server, f.router, () => companyB, authDb);

    const tools = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
    const result = await (server as unknown as { executeToolHandler: (tool: unknown, args: unknown, extra: unknown) => Promise<{ isError?: boolean }> })
      .executeToolHandler(tools.update_company_playbook, { salesTargets: "attempt" }, {});

    expect(result.isError).toBe(true);
    expect(f.routed).toEqual([]);
  });
});
