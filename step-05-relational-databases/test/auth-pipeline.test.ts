import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createAuth, type AuthEnv } from "../src/auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, type AccessTokenClaims, type Caller } from "../src/auth/caller.js";

// Synthetic identities only; no output of identifiers, claims, tokens, credentials, or customer data.
const BASE_URL = "http://localhost:8787";
const RESOURCE = `${BASE_URL}/mcp`;
const ORG_ID = "test-org-auth-pipeline";
const USER_ID = "test-user-auth-pipeline";
const CLIENT_ID = "test-client-auth-pipeline";
const NOW = "2026-12-06T00:00:00.000Z";

function testAuth() {
  return createAuth(env as AuthEnv, new Request(`${RESOURCE}`, { method: "POST" }));
}

async function seedMember(): Promise<void> {
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(`INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)`).bind(USER_ID, "Test User", "test@example.invalid", 1, NOW, NOW),
    env.AUTH_DB.prepare(`INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)`).bind(ORG_ID, "Test Organization", "test-org-auth-pipeline", NOW),
    env.AUTH_DB.prepare(`INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)`).bind("test-member-auth-pipeline", ORG_ID, USER_ID, "member", NOW),
  ]);
}

beforeEach(async () => {
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(`DELETE FROM member`),
    env.AUTH_DB.prepare(`DELETE FROM organization`),
    env.AUTH_DB.prepare(`DELETE FROM user`),
  ]);
});

async function issueTestToken(auth: ReturnType<typeof createAuth>, payloadOverrides: Record<string, unknown> = {}): Promise<string> {
  const authContext = await auth.$context;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = {
    iss: authContext.baseURL,
    aud: RESOURCE,
    sub: USER_ID,
    azp: CLIENT_ID,
    org_id: ORG_ID,
    iat: nowSeconds,
    exp: nowSeconds + 300,
    ...payloadOverrides,
  };
  // Better Auth exposes this server-only plugin endpoint at runtime; its generic AppAuth type omits it.
  const api = (auth as unknown as { api: { signJWT: (input: { body: { payload: Record<string, unknown> } }) => Promise<{ token: string }> } }).api;
  const result = await api.signJWT({ body: { payload } });
  return result.token;
}

function mcpRequest(token?: string): Request {
  const headers = new Headers({ "content-type": "application/json", accept: "application/json, text/event-stream" });
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  return new Request(RESOURCE, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
}

describe("Step 05 authenticated MCP pipeline (synthetic isolated D1 only)", () => {
  it("real requireMcpAuth verifies JWT; resolveCaller checks D1; toAuthInfo; callerFrom propagate caller", async () => {
    await seedMember();
    const auth = testAuth();
    const token = await issueTestToken(auth);

    let jwtHandlerReached = false;
    let orgIdResolved = false;
    let d1MembershipRecheckPassed = false;
    let callerContextPropagated = false;
    let callerFromVerified = false;

    const protectedHandler = requireMcpAuth(auth, async (request, claims) => {
      jwtHandlerReached = true;
      const caller = await resolveCaller(claims as AccessTokenClaims);
      if (!caller) return new Response(null, { status: 403 });

      orgIdResolved = caller.orgId === ORG_ID;
      d1MembershipRecheckPassed = true; // resolveCaller returns non-null only after D1 member row exists.
      const authInfo = toAuthInfo(token, claims as AccessTokenClaims, caller);
      const from = callerFrom({ era: "modern", authInfo });
      callerFromVerified = from.userId === caller.userId && from.orgId === caller.orgId && from.role === caller.role;
      callerContextPropagated = authInfo.extra?.caller === caller && from.orgId === caller.orgId;
      return new Response(null, { status: 204 });
    }, { resource: RESOURCE });

    const response = await protectedHandler(mcpRequest(token));
    expect(response.status).toBe(204);
    expect(jwtHandlerReached).toBe(true); // requireMcpAuth reached handler only after successful verification.
    expect(orgIdResolved).toBe(true);
    expect(d1MembershipRecheckPassed).toBe(true);
    expect(callerContextPropagated).toBe(true);
    expect(callerFromVerified).toBe(true);
  });

  it("real requireMcpAuth rejects missing, malformed, expired, wrong-issuer, wrong-audience, and missing-azp tokens", async () => {
    const auth = testAuth();
    const valid = await issueTestToken(auth);
    const expired = await issueTestToken(auth, { exp: Math.floor(Date.now() / 1000) - 10 });
    const wrongIssuer = await issueTestToken(auth, { iss: "http://localhost:8787/api/auth/not-this-issuer" });
    const wrongAudience = await issueTestToken(auth, { aud: `${RESOURCE}/not-this-audience` });
    const missingAzp = await issueTestToken(auth, { azp: undefined });
    const cases = [undefined, "not-a-jwt", `${valid}.tampered`, expired, wrongIssuer, wrongAudience, missingAzp];

    for (const token of cases) {
      let handlerCalled = false;
      const protectedHandler = requireMcpAuth(auth, async () => { handlerCalled = true; return new Response(null, { status: 204 }); }, { resource: RESOURCE });
      const response = await protectedHandler(mcpRequest(token));
      expect(response.status).toBe(401);
      expect(handlerCalled).toBe(false);
    }
  });

  it("resolveCaller accepts a current D1 member and rejects missing membership, without identity output", async () => {
    await seedMember();
    const claims: AccessTokenClaims = { sub: USER_ID, org_id: ORG_ID, azp: CLIENT_ID };

    const member = await resolveCaller(claims);
    expect(member).not.toBeNull();
    expect(member?.orgId).toBe(ORG_ID);

    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId=? AND organizationId=?`).bind(USER_ID, ORG_ID).run();
    expect(await resolveCaller(claims)).toBeNull();
  });

  it("callerFrom succeeds with verified toAuthInfo context and rejects missing context", async () => {
    await seedMember();
    const auth = testAuth();
    const token = await issueTestToken(auth);
    const caller = await resolveCaller({ sub: USER_ID, org_id: ORG_ID });
    expect(caller).not.toBeNull();

    const authInfo: AuthInfo = toAuthInfo(token, { sub: USER_ID, org_id: ORG_ID, azp: CLIENT_ID }, caller as Caller);
    expect(callerFrom({ era: "modern", authInfo })).toEqual(caller);
    expect(() => callerFrom({ era: "modern" })).toThrow("No authenticated caller on this request.");
    expect(() => callerFrom({ era: "modern", authInfo: { token: "synthetic-not-output", clientId: CLIENT_ID, scopes: [] } })).toThrow("No authenticated caller on this request.");
  });
});
