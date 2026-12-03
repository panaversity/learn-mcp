// Gets a real access token for a fresh signed-in test user against the
// DEPLOYED server, over plain HTTPS - the same authorize -> token
// exchange test/auth.test.ts's getAccessToken() proves inside the
// Workers test runtime, just driven from Node instead of from inside
// the Worker. Needs a pre-registered OAuth client in the deployed D1
// database (one-time setup - see evals/README.md), since there's no
// CIMD metadata document to fetch for this script.
//
// Every fresh sign-up gets its own company as admin (same as the real
// server's own behavior, proven in auth.test.ts), so the token this
// returns can call every tool, including admin-only ones.

const EVAL_CLIENT_ID = "eval-client";
const EVAL_REDIRECT_URI = "http://localhost:9999/callback";

function pkceVerifier(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, 128);
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Buffer.from(digest).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function cookieHeaderFrom(response: Response): string {
  // Plain Node/undici fetch exposes every Set-Cookie header separately
  // (unlike the Workers runtime's folded single header, which is why
  // test/auth.test.ts needs its own comma-splitting helper - this
  // script doesn't).
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]!.trim())
    .join("; ");
}

export async function getEvalAccessToken(baseURL: string): Promise<string> {
  const email = `eval-${crypto.randomUUID()}@example.com`;
  const signUpResponse = await fetch(`${baseURL}/api/auth/sign-up/email`, {
    method: "POST",
    // Better Auth's CSRF protection rejects a state-changing request
    // with no Origin header (or one outside its trustedOrigins, which
    // includes its own baseURL) with 403 MISSING_OR_NULL_ORIGIN -
    // never hit inside test/auth.test.ts's Workers test runtime
    // (worker.fetch() is called directly, with no HTTP layer to add
    // one), but required for a real HTTPS client like this script.
    headers: { "Content-Type": "application/json", Origin: baseURL },
    body: JSON.stringify({ email, password: "eval-password-123", name: "Eval Runner" }),
  });
  if (!signUpResponse.ok) {
    throw new Error(`sign-up failed (${signUpResponse.status}): ${await signUpResponse.text()}`);
  }
  const sessionCookie = cookieHeaderFrom(signUpResponse);

  const verifier = pkceVerifier();
  const codeChallenge = await sha256Base64Url(verifier);
  const resource = `${baseURL}/mcp`;

  const authorizeUrl =
    `${baseURL}/api/auth/oauth2/authorize?response_type=code&client_id=${EVAL_CLIENT_ID}` +
    `&redirect_uri=${encodeURIComponent(EVAL_REDIRECT_URI)}&scope=openid` +
    `&code_challenge=${codeChallenge}&code_challenge_method=S256&resource=${encodeURIComponent(resource)}`;
  const authorizeResponse = await fetch(authorizeUrl, {
    headers: { Cookie: sessionCookie },
    redirect: "manual",
  });
  const location = authorizeResponse.headers.get("location");
  if (!location) {
    throw new Error(
      `authorize did not redirect (status ${authorizeResponse.status}): ` +
        "is the eval-client OAuth client registered in D1? See evals/README.md.",
    );
  }
  const code = new URL(location, baseURL).searchParams.get("code");
  if (!code) {
    throw new Error(`authorize redirect had no code: ${location}`);
  }

  const tokenResponse = await fetch(`${baseURL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: baseURL },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: EVAL_REDIRECT_URI,
      client_id: EVAL_CLIENT_ID,
      code_verifier: verifier,
    }).toString(),
  });
  const tokenBody = (await tokenResponse.json()) as { access_token?: string; error?: string };
  if (!tokenBody.access_token) {
    throw new Error(`token exchange failed: ${JSON.stringify(tokenBody)}`);
  }
  return tokenBody.access_token;
}
