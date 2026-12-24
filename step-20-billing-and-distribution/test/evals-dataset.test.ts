import { exports, env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";
import promptsRaw from "../evals/prompts.json?raw";
import dashboardPromptsRaw from "../evals/dashboard-prompts.json?raw";

type EvalPrompt = {
  id: string;
  persona: string;
  prompt: string;
  expect: { tool: string; args: Record<string, unknown>; widget: string | null; accept?: string[] };
  mcp?: boolean;
};

type Tool = {
  name: string;
  annotations?: { readOnlyHint?: boolean };
  _meta?: { ui?: { resourceUri?: string } };
};

const datasets = [
  { name: "evals/prompts.json", prompts: JSON.parse(promptsRaw) as EvalPrompt[], count: 30 },
  { name: "evals/dashboard-prompts.json", prompts: JSON.parse(dashboardPromptsRaw) as EvalPrompt[], count: 20 }
];
const USER = "evals-dataset-user";
const ORG = "evals-dataset-org";
let token = "";

function widgetFor(tool: Tool | undefined): string | null {
  const uri = tool?._meta?.ui?.resourceUri;
  return uri ? /widgets\/([^/.]+)\.html/.exec(uri)?.[1] ?? null : null;
}

async function listTools(): Promise<Tool[]> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/list", params: {} })
  }));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return (JSON.parse(data!) as { result?: { tools?: Tool[] } }).result?.tools ?? [];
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
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(USER, "Evals Dataset User", "evals-dataset@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(ORG, "Evals Dataset Company", "evals-dataset-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("evals-dataset-member", ORG, USER, "admin", now).run();
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: USER, orgId: ORG, aud: resource, azp: "step17-vitest", iss: issuer, scope: "sales:read sales:write" } }
  });
  token = signed.token;
});

describe("the eval prompt sets", () => {
  for (const dataset of datasets) {
    it(`${dataset.name}: has ${dataset.count} prompts with unique ids and complete fields`, async () => {
      expect(dataset.prompts).toHaveLength(dataset.count);
      expect(new Set(dataset.prompts.map((prompt) => prompt.id)).size).toBe(dataset.count);
      for (const prompt of dataset.prompts) {
        expect(prompt.prompt, prompt.id).toBeTruthy();
        expect(prompt.persona, prompt.id).toBeTruthy();
        expect(prompt.expect.args, prompt.id).toBeTypeOf("object");
      }
    });

    it(`${dataset.name}: names only tools the server registers, with the right widget`, async () => {
      const tools = await listTools();
      const byName = new Map(tools.map((tool) => [tool.name, tool]));
      expect(tools.length).toBeGreaterThan(0);
      for (const prompt of dataset.prompts) {
        for (const name of [prompt.expect.tool, ...(prompt.expect.accept ?? [])]) {
          expect(byName.has(name), `${prompt.id}: ${name}`).toBe(true);
        }
        expect(widgetFor(byName.get(prompt.expect.tool)), prompt.id).toBe(prompt.expect.widget);
      }
    });

    it(`${dataset.name}: marks only read-only tools for the MCP run, and keeps that run short`, async () => {
      const tools = await listTools();
      const byName = new Map(tools.map((tool) => [tool.name, tool]));
      const mcpPrompts = dataset.prompts.filter((prompt) => prompt.mcp);
      expect(mcpPrompts.length).toBeGreaterThan(0);
      expect(mcpPrompts.length).toBeLessThanOrEqual(15);
      for (const prompt of mcpPrompts) {
        expect(byName.get(prompt.expect.tool)?.annotations?.readOnlyHint, prompt.id).toBe(true);
      }
    });
  }
});
