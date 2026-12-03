import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { getMcpResource } from "../src/auth";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

beforeAll(async () => {
  await env.DB.exec(migrationSql);
});

// Self-contained, same reasoning as tenancy.test.ts and auth.test.ts:
// test helpers are duplicated across files rather than imported, so
// each file can run alone.
const TEST_CLIENT_ID = "test-client";
const REDIRECT_URI = "http://localhost:9999/callback";

async function ensureTestClient(): Promise<void> {
  const resource = getMcpResource();
  await env.DB.prepare(
    `insert into oauthResource (id, identifier, name, createdAt, updatedAt)
     values (?, ?, 'Test MCP resource', datetime('now'), datetime('now'))
     on conflict(identifier) do nothing`,
  )
    .bind(crypto.randomUUID(), resource)
    .run();

  await env.DB.prepare(
    `insert into oauthClient
       (id, clientId, disabled, skipConsent, scopes, redirectUris, tokenEndpointAuthMethod, grantTypes, responseTypes, requirePKCE, createdAt, updatedAt)
     values (?, ?, 0, 1, ?, ?, 'none', ?, ?, 1, datetime('now'), datetime('now'))
     on conflict(clientId) do nothing`,
  )
    .bind(
      crypto.randomUUID(),
      TEST_CLIENT_ID,
      JSON.stringify(["openid"]),
      JSON.stringify([REDIRECT_URI]),
      JSON.stringify(["authorization_code"]),
      JSON.stringify(["code"]),
    )
    .run();

  const linked = await env.DB.prepare(
    "select 1 from oauthClientResource where clientId = ? and resourceId = ?",
  )
    .bind(TEST_CLIENT_ID, resource)
    .first();
  if (!linked) {
    await env.DB.prepare(
      "insert into oauthClientResource (id, clientId, resourceId, createdAt) values (?, ?, ?, datetime('now'))",
    )
      .bind(crypto.randomUUID(), TEST_CLIENT_ID, resource)
      .run();
  }
}

async function callWorker(request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function sessionCookieHeader(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  return setCookie
    .split(/,(?=\s*[\w.-]+=)/)
    .map((part) => part.split(";")[0]!.trim())
    .join("; ");
}

async function signUpUser(email: string, name: string): Promise<string> {
  const response = await callWorker(
    new Request("http://localhost/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "password123", name }),
    }),
  );
  expect(response.status).toBe(200);
  return sessionCookieHeader(response);
}

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  const verifier = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, 128);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

async function getAccessToken(sessionCookie: string): Promise<string> {
  await ensureTestClient();
  const { verifier, challenge } = await pkcePair();
  const resource = getMcpResource();

  const authorizeUrl =
    `http://localhost/api/auth/oauth2/authorize?response_type=code&client_id=${TEST_CLIENT_ID}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=openid` +
    `&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent(resource)}`;
  const authorizeResponse = await callWorker(
    new Request(authorizeUrl, { headers: { Cookie: sessionCookie }, redirect: "manual" }),
  );
  expect(authorizeResponse.status).toBe(302);
  const location = authorizeResponse.headers.get("location");
  if (!location) throw new Error("authorize did not redirect");
  const code = new URL(location).searchParams.get("code");
  if (!code) throw new Error(`authorize redirect had no code: ${location}`);

  const tokenResponse = await callWorker(
    new Request("http://localhost/api/auth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: TEST_CLIENT_ID,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  const tokenBody = (await tokenResponse.json()) as { access_token?: string; error?: string };
  if (!tokenBody.access_token) {
    throw new Error(`token exchange failed: ${JSON.stringify(tokenBody)}`);
  }
  return tokenBody.access_token;
}

async function createSignedInUser(email: string, name: string): Promise<string> {
  const cookie = await signUpUser(email, name);
  return getAccessToken(cookie);
}

// A bare JSON-RPC call, not tools/call - skills/list, skills/get and
// tools/call all go through the same dispatch inside createMcpHandler,
// so this is the same shape callTool() in the other test files uses,
// just with a different method and params.
async function callMethod(accessToken: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  const response = await callWorker(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return await response.json();
}

interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string };
}

interface ListSkillsResponse {
  result?: { skills: SkillEntry[]; cacheScope?: string };
  error?: { code: number; message: string };
}

interface GetSkillResponse {
  result?: { skill?: SkillEntry; cacheScope?: string };
  error?: { code: number; message: string };
}

describe("skills over MCP: per-company isolation", () => {
  it("each company sees the shared skill plus only its own company-playbook skill", async () => {
    const tokenA = await createSignedInUser("skills-a-admin@example.com", "Company A Admin");
    const tokenB = await createSignedInUser("skills-b-admin@example.com", "Company B Admin");

    const listA = (await callMethod(tokenA, "skills/list", {})) as ListSkillsResponse;
    const listB = (await callMethod(tokenB, "skills/list", {})) as ListSkillsResponse;

    expect(listA.result?.skills).toHaveLength(2);
    expect(listB.result?.skills).toHaveLength(2);

    const namesA = listA.result!.skills.map((s) => s.frontmatter.name).sort();
    const namesB = listB.result!.skills.map((s) => s.frontmatter.name).sort();
    expect(namesA).toEqual(["company-playbook", "monthly-sales-review"]);
    expect(namesB).toEqual(["company-playbook", "monthly-sales-review"]);

    // Both companies' playbook skills share the same name and URI
    // (the URI never encodes the company - see src/skills.ts), but
    // what skills/get actually returns for that same URI must differ
    // per caller, since each is built fresh from getTenantContext().
    const playbookUriA = listA.result!.skills.find((s) => s.frontmatter.name === "company-playbook")!.uri;
    const playbookUriB = listB.result!.skills.find((s) => s.frontmatter.name === "company-playbook")!.uri;
    expect(playbookUriA).toBe(playbookUriB);

    expect(listA.result?.cacheScope).toBe("private");
    expect(listB.result?.cacheScope).toBe("private");
  });

  it("company-playbook content reflects the caller's own settings, never another company's", async () => {
    const tokenA = await createSignedInUser("skills-c-admin@example.com", "Company C Admin");
    const tokenB = await createSignedInUser("skills-d-admin@example.com", "Company D Admin");

    await callMethod(tokenA, "tools/call", {
      name: "update_company_playbook",
      arguments: { salesTargets: "Company C's secret target: $999,000/quarter" },
    });

    const listA = (await callMethod(tokenA, "skills/list", {})) as ListSkillsResponse;
    const playbookUri = listA.result!.skills.find((s) => s.frontmatter.name === "company-playbook")!.uri;

    const getA = (await callMethod(tokenA, "skills/get", { uri: playbookUri })) as GetSkillResponse;
    const getB = (await callMethod(tokenB, "skills/get", { uri: playbookUri })) as GetSkillResponse;
    expect(getA.result?.cacheScope).toBe("private");
    expect(getB.result?.cacheScope).toBe("private");

    const readA = (await callMethod(tokenA, "resources/read", { uri: playbookUri })) as {
      result?: { contents: Array<{ text: string }> };
    };
    const readB = (await callMethod(tokenB, "resources/read", { uri: playbookUri })) as {
      result?: { contents: Array<{ text: string }> };
    };
    expect(readA.result?.contents[0]?.text).toContain("999,000");
    expect(readB.result?.contents[0]?.text ?? "").not.toContain("999,000");
  });

  it("a non-admin member can't call update_company_playbook", async () => {
    const adminCookie = await signUpUser("skills-member-admin@example.com", "Admin");
    const adminSession = await callWorker(
      new Request("http://localhost/api/auth/get-session", { headers: { Cookie: adminCookie } }),
    );
    const { user: admin } = (await adminSession.json()) as { user: { id: string } };
    const orgId = (
      await env.DB.prepare("select organizationId from member where userId = ?").bind(admin.id).first<{
        organizationId: string;
      }>()
    )?.organizationId;

    const memberCookie = await signUpUser("skills-member-member@example.com", "Member");
    const memberSession = await callWorker(
      new Request("http://localhost/api/auth/get-session", { headers: { Cookie: memberCookie } }),
    );
    const { user: member } = (await memberSession.json()) as { user: { id: string } };
    await env.DB.prepare("update member set organizationId = ?, role = 'member' where userId = ?")
      .bind(orgId, member.id)
      .run();

    const memberToken = await getAccessToken(memberCookie);
    const result = (await callMethod(memberToken, "tools/call", {
      name: "update_company_playbook",
      arguments: { salesTargets: "should be refused" },
    })) as { result?: { isError?: boolean; content: Array<{ text: string }> } };
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text).toContain("admin");
  });
});
