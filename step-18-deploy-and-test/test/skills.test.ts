import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";

type SkillEntry = {
  uri?: string;
  frontmatter?: { name?: string; description?: string };
  resources?: Array<{ uri?: string; digest?: string; size?: number }> | "dynamic";
};

type McpResponse = {
  result?: {
    skills?: SkillEntry[];
    skill?: SkillEntry;
    contents?: Array<{ uri?: string; mimeType?: string; text?: string }>;
    content?: Array<{ text?: string }>;
    isError?: boolean;
    ttlMs?: number;
    cacheScope?: string;
  };
  error?: { code?: number; message?: string };
};

const alpha = {
  orgId: "step10-skill-alpha",
  userId: "step10-skill-alpha-user",
  memberId: "step10-skill-alpha-member",
  terms: "Alpha terms: net 30, no returns after 14 days.",
  steps: "Alpha sign-off: a manager approves orders above 5000."
};
const beta = {
  orgId: "step10-skill-beta",
  userId: "step10-skill-beta-user",
  memberId: "step10-skill-beta-member",
  terms: "Beta terms: prepayment required.",
  steps: "Beta sign-off: the owner approves every order."
};

const skillUri = "skill://monthly-sales-review/SKILL.md";
const templateUri = "skill://monthly-sales-review/references/report-template.md";
const companySkillUri = "skill://company-playbook/SKILL.md";
const tokens = new Map<string, string>();

async function createToken(company: typeof alpha): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: company.userId, iss: issuer, aud: resource, azp: "step10-vitest-client", orgId: company.orgId, scope: "sales:read sales:write" } }
  });
  return signed.token;
}

async function call(method: string, params: Record<string, unknown> = {}, orgId = alpha.orgId): Promise<McpResponse> {
  const headers: Record<string, string> = {
    host: "localhost:5173",
    "content-type": "application/json",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${tokens.get(orgId)}`
  };
  if (method === "resources/read" && typeof params.uri === "string") headers["mcp-name"] = params.uri;
  if (method === "tools/call" && typeof params.name === "string") headers["mcp-name"] = params.name;
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "step10-vitest", version: "0.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {}
        },
        ...params
      }
    })
  }));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function seedPlaybook(company: typeof alpha, overrides: Partial<{ productTerms: string; signoffSteps: string; salesTarget: number }> = {}): Promise<void> {
  await env.SETTINGS_KV.put(`org:${company.orgId}:playbook`, JSON.stringify({
    scope: "verified signed-in company",
    configured: true,
    salesTarget: 25000,
    productTerms: company.terms,
    signoffSteps: company.steps,
    updatedAt: "2026-12-18T00:00:00.000Z",
    ...overrides
  }));
}

function companyEntry(skills: SkillEntry[]): SkillEntry | undefined {
  return skills.find((skill) => skill.uri === companySkillUri);
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  for (const company of [alpha, beta]) {
    await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
      .bind(company.userId, company.orgId, `${company.orgId}@example.test`, 1, now, now).run();
    await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
      .bind(company.orgId, company.orgId, company.orgId, now).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind(company.memberId, company.orgId, company.userId, "member", now).run();
    tokens.set(company.orgId, await createToken(company));
    await seedPlaybook(company);
  }
});

describe("Skills over MCP", () => {
  it("lists the shared skill and this company's playbook with private caching", async () => {
    const response = await call("skills/list");
    const skills = response.result?.skills ?? [];
    expect(skills.map((skill) => skill.uri)).toEqual(expect.arrayContaining([skillUri, companySkillUri]));
    expect(response.result?.cacheScope).toBe("private");
    expect(response.result?.ttlMs).toBe(0);
  });

  it("serves SKILL.md with the bytes the manifest describes", async () => {
    const listing = await call("skills/list");
    const entry = (listing.result?.skills ?? []).find((skill) => skill.uri === skillUri);
    const manifest = entry?.resources as Array<{ uri?: string; digest?: string; size?: number }>;
    const file = manifest.find((item) => item.uri === skillUri);

    const response = await call("resources/read", { uri: skillUri });
    const content = response.result?.contents?.[0];
    expect(content?.uri).toBe(skillUri);
    expect(content?.mimeType).toBe("text/markdown");
    expect(content?.text).toContain("name: monthly-sales-review");
    expect(`sha256:${await sha256(content!.text!)}`).toBe(file?.digest);
    expect(new TextEncoder().encode(content!.text!).byteLength).toBe(file?.size);
  });

  it("reads a supporting file by its relative URI", async () => {
    const response = await call("resources/read", { uri: templateUri });
    const content = response.result?.contents?.[0];
    expect(content?.uri).toBe(templateUri);
    expect(content?.text).toContain("Monthly sales review");
  });

  it("rejects an unknown skill URI", async () => {
    const response = await call("skills/get", { uri: "skill://does-not-exist/SKILL.md" });
    expect(response.error?.code).toBe(-32602);
  });

  it("never shows one company's playbook to another through list, get or read", async () => {
    const alphaList = companyEntry((await call("skills/list", {}, alpha.orgId)).result?.skills ?? []);
    const betaList = companyEntry((await call("skills/list", {}, beta.orgId)).result?.skills ?? []);
    const alphaDigest = (alphaList?.resources as Array<{ uri?: string; digest?: string }>).find((file) => file.uri === companySkillUri)?.digest;
    const betaDigest = (betaList?.resources as Array<{ uri?: string; digest?: string }>).find((file) => file.uri === companySkillUri)?.digest;
    expect(alphaDigest).toBeTruthy();
    expect(betaDigest).toBeTruthy();
    expect(alphaDigest).not.toBe(betaDigest);

    const alphaGet = await call("skills/get", { uri: companySkillUri }, alpha.orgId);
    const betaGet = await call("skills/get", { uri: companySkillUri }, beta.orgId);
    const digestOf = (entry?: SkillEntry) => (entry?.resources as Array<{ uri?: string; digest?: string }>).find((file) => file.uri === companySkillUri)?.digest;
    expect(digestOf(alphaGet.result?.skill)).toBe(alphaDigest);
    expect(digestOf(betaGet.result?.skill)).toBe(betaDigest);

    const alphaText = (await call("resources/read", { uri: companySkillUri }, alpha.orgId)).result?.contents?.[0]?.text ?? "";
    const betaText = (await call("resources/read", { uri: companySkillUri }, beta.orgId)).result?.contents?.[0]?.text ?? "";
    expect(alphaText).toContain(alpha.terms);
    expect(alphaText).not.toContain(beta.terms);
    expect(betaText).toContain(beta.terms);
    expect(betaText).not.toContain(alpha.terms);
  });

  it("changes the playbook digest when the company settings change", async () => {
    const before = await call("skills/get", { uri: companySkillUri }, alpha.orgId);
    await seedPlaybook(alpha, { productTerms: "Alpha terms v2: net 45." });
    const after = await call("skills/get", { uri: companySkillUri }, alpha.orgId);
    const digestOf = (entry?: SkillEntry) => (entry?.resources as Array<{ uri?: string; digest?: string }>).find((file) => file.uri === companySkillUri)?.digest;
    expect(digestOf(after.result?.skill)).not.toBe(digestOf(before.result?.skill));

    const text = (await call("resources/read", { uri: companySkillUri }, alpha.orgId)).result?.contents?.[0]?.text ?? "";
    expect(text).toContain("net 45");
  });

  it("refuses the admin-only playbook tool to a member", async () => {
    const response = await call("tools/call", {
      name: "update_company_playbook",
      arguments: { salesTarget: 1000, productTerms: "New terms", signoffSteps: "New steps" }
    }, alpha.orgId);
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("admin");
  });
});
