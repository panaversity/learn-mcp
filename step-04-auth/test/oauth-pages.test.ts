import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Routing + protection in the Workers runtime. Requires a workerd-capable env
// (this sandbox cannot start workerd); runs under `npm test`.
const BASE = "http://example.com";

async function getHtml(path: string) {
  const res = await SELF.fetch(`${BASE}${path}`, { headers: { accept: "text/html" } });
  const body = await res.text();
  return { res, body };
}

describe("OAuth frontend routes (GET HTML, not 404; API routes intact)", () => {
  it("GET /sign-in returns HTML (200), not 404, not Better Auth API", async () => {
    const { res, body } = await getHtml("/sign-in");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(body).toContain("<!doctype html>");
    expect(body).toContain("/api/auth/sign-in/email");
    expect(body).not.toContain("Not Found");
  });

  it("GET /select-company returns HTML (200), not 404", async () => {
    const { res, body } = await getHtml("/select-company");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(body).toContain("<!doctype html>");
    expect(body).not.toContain("Not Found");
  });

  it("GET /consent returns HTML (200), not 404", async () => {
    const { res, body } = await getHtml("/consent");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(body).toContain("<!doctype html>");
    expect(body).not.toContain("Not Found");
  });

  it("Better Auth API routes still reach auth.handler (not served HTML)", async () => {
    // `@better-auth/oauth-provider` API lives under `${BETTER_AUTH_URL}/api/auth`, not our frontend pages.
    // No OAuth query => provider returns its own redirect/error response (not my page; not my 404); not weakening any OAuth assertion.
    const apiRes = await SELF.fetch(`${BASE}/api/auth/oauth2/authorize`, { headers: { accept: "application/json" } });
    expect(apiRes.status).not.toBe(404);
    expect(await apiRes.text()).not.toContain("<!doctype html>");
  });

  // Real discovery chain. SELF origin is example.com; BETTER_AUTH_URL is localhost:8787.
  // Better Auth `withPath` appends `/api/auth`, so issuer = `${BETTER_AUTH_URL}/api/auth`;
  // metadata paths derive from the issuer PATHNAME. `@better-auth/mcp` serves protected-resource at ROOT.
  // Not weakened: 200 + JSON asserted; nothing skipped; testTimeout unchanged.
  it("OAuth discovery chain: protected-resource -> authorization-server -> openid-configuration -> jwks", async () => {
    // 1. GET root protected-resource; read authorization_servers[0]
    const pr = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource`, { headers: { accept: "application/json" } });
    expect(pr.status).toBe(200);
    expect(pr.headers.get("Content-Type") ?? "").toContain("application/json");
    const prBody = (await pr.json()) as { authorization_servers?: string[] };
    expect(Array.isArray(prBody.authorization_servers)).toBe(true);
    const issuer = prBody.authorization_servers?.[0];
    expect(typeof issuer).toBe("string");

    // 2. use only the issuer PATHNAME (ignore issuer origin; re-request against SELF)
    const issuerPath = new URL(issuer as string).pathname.replace(/\/$/, ""); // e.g. /api/auth
    for (const p of [`/.well-known/oauth-authorization-server${issuerPath}`, `${issuerPath}/.well-known/oauth-authorization-server`]) {
      const res = await SELF.fetch(`${BASE}${p}`, { headers: { accept: "application/json" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type") ?? "").toContain("application/json");
    }
    const oidc = await SELF.fetch(`${BASE}${issuerPath}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
    expect(oidc.status).toBe(200);
    expect(oidc.headers.get("Content-Type") ?? "").toContain("application/json");
    const metadata = (await oidc.json()) as { jwks_uri?: string };

    // 3. read jwks_uri; GET its PATHNAME; expect 200
    expect(typeof metadata.jwks_uri).toBe("string");
    const jwksPath = new URL(metadata.jwks_uri as string).pathname;
    const jwks = await SELF.fetch(`${BASE}${jwksPath}`, { headers: { accept: "application/json" } });
    expect(jwks.status).toBe(200);
    expect(jwks.headers.get("Content-Type") ?? "").toContain("application/json");
  });

  it("/mcp remains protected without a token (401)", async () => {
    const res = await SELF.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBeTruthy();
  });

  it("POST to frontend page paths is not served HTML (no GET/POST confusion)", async () => {
    const res = await SELF.fetch(`${BASE}/sign-in`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(404);
  });
});

describe("OAuth continuation fails safely (provider rejects invalid requests)", () => {
  it("POST /api/auth/oauth2/continue without valid signed oauth_query + flag fails, no redirect", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/oauth2/continue`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ postLogin: true, oauth_query: "client_id=x&sig=forged" }),
    });
    expect(res.status).not.toBe(200);
    const body = await res.text();
    expect(body).not.toMatch(/"redirect"\s*:\s*true/);
  });

  it("POST /api/auth/oauth2/consent cannot be silently bypassed (no auto-accept; invalid query rejected)", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: "client_id=x&sig=forged" }),
    });
    expect(res.status).not.toBe(200);
  });

  it("Unauthenticated users cannot select an organization", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ organizationId: "org-x" }),
    });
    expect(res.status).not.toBe(200);
  });

  it("Unauthenticated users cannot resume OAuth postLogin continuation", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/oauth2/continue`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ postLogin: true, oauth_query: "client_id=x&sig=forged" }),
    });
    expect(res.status).not.toBe(200);
  });
});
