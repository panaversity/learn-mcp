import { env, exports } from "cloudflare:workers";

/**
 * Signs a brand-new user in through the real OAuth flow, exactly as Claude or
 * ChatGPT would, and returns an access token for /mcp:
 *   register the app (DCR) → sign up (creates a personal company) → authorize
 *   → choose the company → consent → exchange the code for a token.
 * Nothing is faked: the token is signed by the Worker's own keys.
 */
const ORIGIN = "http://localhost:8787"; // matches BETTER_AUTH_URL in vitest.config.ts
const REDIRECT_URI = "http://127.0.0.1:9999/callback";

export type SignedIn = { token: string; userId: string; orgId: string; email: string };

/**
 * With `joinOrgId`, the new user is also added to that company as a plain
 * member (as an admin's invitation would), and connects to it instead of their
 * personal company. That gives tests two people in the same company.
 */
/**
 * With `chooseOrgId`, the new user tries to connect to that company WITHOUT
 * being a member of it (a cross-tenant test): the sign-in is expected to fail.
 */
/**
 * With `scope`, the app asks for exactly those scopes (step 16 tests). The
 * default asks for everything, read, write and admin, as an admin's app would
 * after stepping up, so tests about something else are not refused for scope.
 */
export const ALL_SCOPES = "openid profile email offline_access stockroom:read stockroom:write stockroom:admin";

export async function signIn(name = "Test User", options: { joinOrgId?: string; chooseOrgId?: string; scope?: string } = {}): Promise<SignedIn> {
  const browser = new Browser();

  const registered = await browser.json("/api/auth/oauth2/register", {
    client_name: "Test client",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: "native",
  });
  const clientId = registered.client_id as string;

  const email = `${crypto.randomUUID()}@example.com`;
  const signUp = await browser.json("/api/auth/sign-up/email", { name, email, password: "correct-horse-battery" });
  const userId = (signUp.user as { id: string }).id;

  let orgId: string;
  if (options.chooseOrgId) {
    orgId = options.chooseOrgId;
  } else if (options.joinOrgId) {
    orgId = options.joinOrgId;
    await env.DB.prepare(`insert into "member" ("id", "organizationId", "userId", "role", "createdAt") values (?, ?, ?, 'member', ?)`)
      .bind(crypto.randomUUID(), orgId, userId, new Date().toISOString())
      .run();
  } else {
    const companies = (await browser.json("/api/auth/organization/list")) as unknown as { id: string }[];
    orgId = companies[0]!.id;
  }

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: options.scope ?? ALL_SCOPES,
    state: "test",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const picker = await browser.json(`/api/auth/oauth2/authorize?${authorize}`);
  await browser.json("/api/auth/organization/set-active", { organizationId: orgId });
  const consentPage = await browser.json("/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(picker.url as string) });
  const back = await browser.json("/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(consentPage.url as string) });
  const code = new URL(back.url as string).searchParams.get("code")!;

  const tokens = await browser.form("/api/auth/oauth2/token", {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    resource: `${ORIGIN}/mcp`,
  });
  return { token: tokens.access_token as string, userId, orgId, email };
}

/** Keeps the session cookie between calls, like a browser tab would. */
class Browser {
  private cookies = new Map<string, string>();
  // Each simulated person signs in from their own address (a TEST-NET-2 IP,
  // RFC 5737, never routed), as real users would. Otherwise every sign-up in a
  // test file would share one address and trip Better Auth's rate limit, which
  // counts per IP (see auth.ts).
  private ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;

  async json(path: string, body?: unknown): Promise<Record<string, unknown>> {
    return this.send(path, body === undefined ? undefined : JSON.stringify(body), "application/json");
  }

  async form(path: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    return this.send(path, new URLSearchParams(body).toString(), "application/x-www-form-urlencoded");
  }

  private async send(path: string, body: string | undefined, contentType: string): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { origin: ORIGIN, accept: "application/json", "cf-connecting-ip": this.ip };
    if (body !== undefined) headers["content-type"] = contentType;
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const response = await exports.default.fetch(
      new Request(ORIGIN + path, { method: body === undefined ? "GET" : "POST", headers, body }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`${path} failed with ${response.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as Record<string, unknown>;
  }
}

/** The part of a page URL that Better Auth signed (same rule as src/auth/pages.ts). */
function signedQuery(url: string): string {
  const params = new URL(url, ORIGIN).searchParams;
  const signed = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
  return out.toString();
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
