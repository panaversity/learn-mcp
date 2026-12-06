import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";

/**
 * The three small pages the OAuth flow needs.
 *
 * Better Auth redirects the browser here during /oauth2/authorize. Each page
 * gets a signed query (`oauth_query`) that carries the original authorize
 * parameters; the page posts it back so the flow can resume. Keeping that
 * signature is what stops someone from changing the redirect URI midway.
 *
 * The pages are plain HTML with a little inline JavaScript: this step is about
 * identity, not about a front end, and a Worker can return HTML directly.
 */

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });

/**
 * Keep only the parameters Better Auth signed, then verify them, exactly as
 * the Better Auth docs describe. Page-specific parameters (ours or anyone's)
 * would otherwise break the signature.
 */
export async function readSignedQuery(
  auth: Auth,
  request: Request,
): Promise<URLSearchParams | null> {
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();

  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(query, secret))) return null;

  return new URLSearchParams(query);
}

const page = (title: string, body: string): Response =>
  new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Stockroom</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
  main { width: 100%; max-width: 26rem; }
  h1 { font-size: 1.35rem; margin: 0 0 .25rem; }
  p.lead { margin: 0 0 1.25rem; opacity: .75; }
  label { display: block; margin: .75rem 0 .25rem; font-weight: 600; font-size: .9rem; }
  input { width: 100%; box-sizing: border-box; padding: .6rem .7rem; font: inherit; border: 1px solid color-mix(in srgb, currentColor 25%, transparent); border-radius: .5rem; background: transparent; color: inherit; }
  button { font: inherit; font-weight: 600; padding: .65rem 1rem; border-radius: .5rem; border: 1px solid transparent; cursor: pointer; }
  button.primary { background: #2f6f4f; color: #fff; width: 100%; margin-top: 1.1rem; }
  button.secondary { background: transparent; border-color: color-mix(in srgb, currentColor 25%, transparent); color: inherit; }
  .row { display: flex; gap: .6rem; margin-top: 1.1rem; }
  .row button { flex: 1; }
  .error { color: #b3261e; margin-top: .9rem; font-size: .9rem; }
  .muted { opacity: .7; font-size: .85rem; }
  ul { padding-left: 1.1rem; }
  code { font-size: .85rem; opacity: .85; }
</style>
</head>
<body><main>${body}</main></body>
</html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

const errorPage = (message: string, status = 400): Response =>
  page("Something went wrong", `<h1>Something went wrong</h1><p class="lead">${escapeHtml(message)}</p>`);

/**
 * Sign in, or create an account on the first visit.
 *
 * The form posts to Better Auth with the signed query as `oauth_query`. When
 * the request carries one and the sign-in creates a session, Better Auth
 * answers with the next URL in the flow, so this page just follows it.
 */
export async function signInPage(auth: Auth, request: Request): Promise<Response> {
  const query = await readSignedQuery(auth, request);
  const oauthQuery = query?.toString() ?? "";

  return page(
    "Sign in",
    `<h1>Stockroom Inventory</h1>
<p class="lead">Sign in to connect your stockroom. First time? Create an account — we make your company for you.</p>
<form id="form">
  <label for="name">Name (new accounts only)</label>
  <input id="name" name="name" autocomplete="name" placeholder="Taha Shabbir">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" minlength="8" required>
  <button class="primary" type="submit" data-mode="sign-in">Sign in</button>
  <div class="row">
    <button class="secondary" type="button" id="sign-up">Create account</button>
  </div>
  <p class="error" id="error" hidden></p>
</form>
<script>
  const oauthQuery = ${JSON.stringify(oauthQuery)};
  const form = document.getElementById("form");
  const errorBox = document.getElementById("error");

  async function submit(mode) {
    errorBox.hidden = true;
    const body = {
      email: document.getElementById("email").value.trim(),
      password: document.getElementById("password").value,
    };
    // mode is the Better Auth path ("sign-in/email" or "sign-up/email"), so
    // match its prefix: sign-up requires a name and sign-in must not send one.
    if (mode.startsWith("sign-up")) body.name = document.getElementById("name").value.trim() || body.email;
    if (oauthQuery) body.oauth_query = oauthQuery;

    const response = await fetch("/api/auth/" + mode, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      errorBox.textContent = data.message || "Sign-in failed. Check the email and password (8+ characters).";
      errorBox.hidden = false;
      return;
    }
    // With a signed query, Better Auth answers with the next step in the flow.
    window.location.href = data.url || (oauthQuery ? "/api/auth/oauth2/authorize?" + oauthQuery : "/");
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit("sign-in/email");
  });
  document.getElementById("sign-up").addEventListener("click", () => void submit("sign-up/email"));
</script>`,
  );
}

/**
 * Ask the user to approve the client that is connecting.
 *
 * The client name and redirect host are shown as claims the client makes about
 * itself: the consent screen tells the user where the answer goes, it does not
 * vouch for who runs the client.
 */
export async function consentPage(auth: Auth, request: Request): Promise<Response> {
  const query = await readSignedQuery(auth, request);
  if (!query) {
    return errorPage("This consent link is invalid or has expired. Start again from Claude or ChatGPT.");
  }

  const clientId = query.get("client_id") ?? "";
  if (!clientId) return errorPage("This consent link is missing its client.");

  let clientName = clientId;
  let redirectHost = query.get("redirect_uri") ?? "";
  try {
    const client = await auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: request.headers,
    });
    clientName = client?.client_name ?? clientId;
    const redirect = client?.redirect_uris?.[0] ?? redirectHost;
    try {
      redirectHost = new URL(redirect).host || redirect;
    } catch {
      redirectHost = redirect;
    }
  } catch {
    // A client we cannot describe is still a client the user must approve, so
    // fall back to the id.
  }

  const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
  const oauthQuery = query.toString();

  return page(
    "Approve access",
    `<h1>Connect ${escapeHtml(clientName)}</h1>
<p class="lead">It is asking for access to your Stockroom inventory data. Your answer goes to <code>${escapeHtml(redirectHost)}</code>.</p>
<p class="muted">Scopes requested:</p>
<ul>${scopes.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join("")}</ul>
<div class="row">
  <button class="secondary" id="deny">Deny</button>
  <button class="primary" id="accept" style="margin-top:0">Allow</button>
</div>
<p class="error" id="error" hidden></p>
<script>
  const oauthQuery = ${JSON.stringify(oauthQuery)};
  async function decide(accept) {
    const response = await fetch("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ accept, oauth_query: oauthQuery }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const box = document.getElementById("error");
      box.textContent = data.message || "Could not save your answer. Try again.";
      box.hidden = false;
      return;
    }
    window.location.href = data.url || "/";
  }
  document.getElementById("accept").addEventListener("click", () => void decide(true));
  document.getElementById("deny").addEventListener("click", () => void decide(false));
</script>`,
  );
}

/**
 * The company step, after sign-in and before consent.
 *
 * Every user needs a company (a tenant) because notes are stored per company.
 * The first sign-in creates one and makes the user its admin; later visits keep
 * it. Then the page resumes the OAuth flow.
 */
export async function welcomePage(auth: Auth, request: Request): Promise<Response> {
  const query = await readSignedQuery(auth, request);
  if (!query) {
    return errorPage("This sign-in link is invalid or has expired. Start again from Claude or ChatGPT.");
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return new Response(null, { status: 302, headers: { location: "/sign-in" } });
  }

  const organizations = await auth.api.listOrganizations({ headers: request.headers });
  let organizationId = session.session.activeOrganizationId ?? organizations[0]?.id ?? null;

  if (!organizationId) {
    const organization = await auth.api.createOrganization({
      headers: request.headers,
      body: {
        name: `${session.user.name || session.user.email}'s company`,
        // Slugs are unique across the deployment, and the user id is too.
        slug: `company-${session.user.id.slice(0, 12)}`,
      },
    });
    organizationId = organization?.id ?? null;
  }

  if (organizationId && session.session.activeOrganizationId !== organizationId) {
    await auth.api.setActiveOrganization({
      headers: request.headers,
      body: { organizationId },
    });
  }

  const oauthQuery = query.toString();

  return page(
    "Almost there",
    `<h1>You're in, ${escapeHtml(session.user.name || session.user.email)}</h1>
<p class="lead">Your company: <strong>${escapeHtml(organizations[0]?.name ?? "creating it now…")}</strong>. Your stock and purchasing data is kept for this company only.</p>
<p class="muted" id="status">Finishing sign-in…</p>
<p class="error" id="error" hidden></p>
<script>
  const oauthQuery = ${JSON.stringify(oauthQuery)};
  fetch("/api/auth/oauth2/continue", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
  })
    .then(async (response) => ({ ok: response.ok, data: await response.json().catch(() => ({})) }))
    .then(({ ok, data }) => {
      if (!ok) throw new Error(data.message || "Could not continue.");
      window.location.href = data.url || "/";
    })
    .catch((error) => {
      document.getElementById("status").hidden = true;
      const box = document.getElementById("error");
      box.textContent = error.message;
      box.hidden = false;
    });
</script>`,
  );
}

export const homePage = (): Response =>
  page(
    "Stockroom Inventory",
    `<h1>Stockroom Inventory</h1>
<p class="lead">This is Stockroom Inventory, a remote MCP server. Connect it from Claude or ChatGPT at <code>/mcp</code>; it asks you to sign in first.</p>
<p class="muted">Signed in? Open <a href="/api/auth/ok">/api/auth/ok</a>. Signed out? That link is the proof that the server protects its data.</p>`,
  );
