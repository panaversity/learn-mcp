import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const indexSource = readFileSync("src/index.ts", "utf8");
const optionsSource = readFileSync("src/auth/options.ts", "utf8");

describe("Step 09 OAuth routing (source checks; no cloud)", () => {
  it("adds rendered GET routes using raw query + nonce; consent reads validated server-side fields", () => {
    expect(indexSource).toContain('p === "/sign-in"');
    expect(indexSource).toContain('p === "/sign-up"');
    expect(indexSource).toContain('p === "/consent"');
    expect(indexSource).toContain('p === "/select-company"');
    expect(indexSource).toContain("rawSignedOauthQuery(url)");
    expect(indexSource).toContain("renderSignInPage({ oauthQuery, nonce })");
    expect(indexSource).toContain("renderSignUpPage({ oauthQuery, nonce })");
    expect(indexSource).toContain("renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes, hasScopeParam: url.searchParams.has(\"scope\") })");
    expect(indexSource).toContain("renderSelectCompanyPage({ oauthQuery, nonce })");
    expect(indexSource).toContain("clientId = url.searchParams.get(\"client_id\") ?? \"\"");
    expect(indexSource).toContain("scopeParam = url.searchParams.get(\"scope\") ?? \"\"");
    expect(indexSource).toContain("scopeParam.split(\" \")");
    expect(indexSource).toContain("clientName = await lookupClientName(env, clientId)");
  });

  it("lookupClientName reads only D1 oauthClient name; never trusts client-supplied display names", () => {
    expect(indexSource).toContain("SELECT name FROM oauthClient WHERE clientId = ?");
    expect(indexSource).toContain("bind(clientId).first<{ name: string | null }>()");
    expect(indexSource).not.toContain("clientName = url.searchParams");
    expect(indexSource).not.toContain("scopeDescriptions");
  });

  it("preserves Better Auth POST + discovery + device + jwks + userinfo + oauth2 + api/auth + well-known routing", () => {
    expect(indexSource).toContain('p.startsWith("/api/auth/")');
    expect(indexSource).toContain('p.startsWith("/.well-known/")');
    expect(indexSource).toContain('p === "/jwks"');
    expect(indexSource).toContain('p === "/userinfo"');
    expect(indexSource).toContain('p.startsWith("/oauth2/")');
    expect(indexSource).toContain('p.startsWith("/device/")');
    expect(indexSource).toContain("auth.handler(request)");
  });

  it("leaves /mcp protected branch + createMcpHandler + requireMcpAuth + resolveCaller + mcp.fetch path intact", () => {
    const mcpProtected = indexSource.slice(indexSource.indexOf("if (url.pathname === ROUTE)"), indexSource.indexOf("const p = url.pathname;"));
    expect(mcpProtected).toContain("requireMcpAuth(auth");
    expect(mcpProtected).toContain("resolveCaller(claims as AccessTokenClaims)");
    expect(mcpProtected).toContain("mcp.fetch(mcpRequest");
    expect(mcpProtected).toContain("toAuthInfo(token, claims as AccessTokenClaims, caller)");
    expect(mcpProtected).not.toContain("renderSignInPage");
    expect(mcpProtected).not.toContain("renderConsentPage");
    expect(indexSource).toContain("export const mcp = createMcpHandler");
    expect(indexSource).toContain("{ route: ROUTE }");
    expect(indexSource).toContain("{ resource: `${baseURL}${ROUTE}` }");
    // Source + live baseline: unauthenticated /mcp returns 401; this test adds no new auth path.
    expect(indexSource).not.toContain("return protectedMcp(request) === 200");
  });

  it("membership count decides select-company; isContinuation avoids loops; no verification toggles", () => {
    expect(optionsSource).toContain("memberships.length <= 1");
    expect(optionsSource).toContain("return false;");
    expect(optionsSource).toContain("isContinuation");
    expect(optionsSource).toContain("PAGES.selectCompany");
    expect(optionsSource).toContain("PAGES.consent");
    expect(optionsSource).toContain("PAGES.signIn");
    expect(optionsSource).toContain("emailAndPassword: { enabled: true, requireEmailVerification: false, minPasswordLength: 12 }");
    expect(optionsSource).not.toContain("requireEmailVerification: true");
  });

  it("does not render org/user injection or verification-on behavior", () => {
    expect(indexSource).not.toContain("renderSignInPage(orgId");
    expect(indexSource).not.toContain("renderConsentPage(orgId");
    expect(optionsSource).not.toContain("EMAIL_NOT_VERIFIED");
    expect(readFileSync("src/auth/oauth-pages.ts", "utf8")).not.toContain("EMAIL_NOT_VERIFIED");
    expect(readFileSync("src/auth/oauth-pages.ts", "utf8")).not.toContain("send-verification-email");
  });
});
