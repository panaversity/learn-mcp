import { AUTH_BASE_PATH, CONSENT_PAGE, SELECT_COMPANY_PAGE, SIGN_IN_PAGE } from "./auth";

/**
 * The three pages a person sees while connecting Claude or ChatGPT:
 *   1. /sign-in         sign in (or create an account)
 *   2. /select-company  pick which company this connection is for
 *   3. /consent         allow or deny the app
 *
 * Better Auth sends the browser to each page with a *signed* query string
 * describing the OAuth request. Each page passes that signed query back to
 * Better Auth (`oauth_query`), which checks the signature, so the page itself
 * can't be used to tamper with the request.
 *
 * Plain HTML with a little script, on purpose: React arrives in step 9.
 * Values from the URL or the server are only ever set with textContent, never
 * as HTML, so they can't inject markup or scripts.
 */

export function renderAuthPage(pathname: string): Response | null {
  switch (pathname) {
    case SIGN_IN_PAGE:
      return page("Sign in", SIGN_IN_BODY, SIGN_IN_SCRIPT);
    case SELECT_COMPANY_PAGE:
      return page("Choose a company", SELECT_COMPANY_BODY, SELECT_COMPANY_SCRIPT);
    case CONSENT_PAGE:
      return page("Allow access", CONSENT_BODY, CONSENT_SCRIPT);
    default:
      return null;
  }
}

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom sales</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${title}</h1>
${body}
<p id="error" role="alert" hidden></p>
</main>
<script>${SHARED_SCRIPT}${script}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Only our own inline script and styles, only calls back to this origin,
      // and never inside someone else's frame (stops clickjacking on the consent button).
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}

const STYLE = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; display: grid; place-items: center; min-height: 100vh; padding: 16px; box-sizing: border-box; }
main { width: 100%; max-width: 380px; }
h1 { font-size: 1.4rem; }
label { display: block; margin: 12px 0 4px; }
input, select { width: 100%; padding: 8px; box-sizing: border-box; font: inherit; }
button { margin-top: 16px; padding: 10px 14px; font: inherit; cursor: pointer; }
.secondary { background: none; border: none; text-decoration: underline; padding: 0; }
#error { color: #c62828; }
code { word-break: break-all; }
`;

// Shared by every page: rebuild the signed OAuth query and call Better Auth.
// signedQuery() keeps exactly the parameters Better Auth signed (the same rule
// as Better Auth's own browser client), so the signature still matches.
const SHARED_SCRIPT = `
const AUTH = ${JSON.stringify(AUTH_BASE_PATH)};
function signedQuery() {
  const params = new URLSearchParams(location.search);
  if (!params.has("sig")) return undefined;
  const signed = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
  }
  return out.toString();
}
async function call(path, body) {
  const response = await fetch(AUTH + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || data.error || "Something went wrong (" + response.status + ").");
  return data;
}
function showError(error) {
  const box = document.getElementById("error");
  box.textContent = error.message;
  box.hidden = false;
}
function follow(data) {
  if (data && data.url) location.href = data.url;
  else showError(new Error("Signed in, but there is no app waiting. Start again from Claude or ChatGPT."));
}
`;

const SIGN_IN_BODY = `
<form id="form">
  <div id="name-field" hidden>
    <label for="name">Your name</label>
    <input id="name" autocomplete="name">
  </div>
  <label for="email">Email</label>
  <input id="email" type="email" autocomplete="email" required>
  <label for="password">Password (at least 10 characters)</label>
  <input id="password" type="password" autocomplete="current-password" minlength="10" required>
  <button id="submit" type="submit">Sign in</button>
</form>
<p><button id="toggle" class="secondary" type="button">New here? Create an account</button></p>
`;

const SIGN_IN_SCRIPT = `
let creating = false;
document.getElementById("toggle").addEventListener("click", () => {
  creating = !creating;
  document.getElementById("name-field").hidden = !creating;
  document.getElementById("name").required = creating;
  document.getElementById("password").autocomplete = creating ? "new-password" : "current-password";
  document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
  document.getElementById("toggle").textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
});
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  try {
    const data = creating
      ? await call("/sign-up/email", { name: document.getElementById("name").value, email, password, oauth_query: signedQuery() })
      : await call("/sign-in/email", { email, password, oauth_query: signedQuery() });
    follow(data);
  } catch (error) { showError(error); }
});
`;

const SELECT_COMPANY_BODY = `
<p>Which company is this connection for? The app will only see that company's data.</p>
<label for="company">Company</label>
<select id="company"></select>
<button id="continue" type="button">Continue</button>
`;

const SELECT_COMPANY_SCRIPT = `
(async () => {
  try {
    const companies = await call("/organization/list");
    const select = document.getElementById("company");
    for (const company of companies) {
      const option = document.createElement("option");
      option.value = company.id;
      option.textContent = company.name;
      select.append(option);
    }
    if (companies.length === 0) showError(new Error("You don't belong to any company yet."));
  } catch (error) { showError(error); }
})();
document.getElementById("continue").addEventListener("click", async () => {
  try {
    // Remember the choice on the browser session, then let Better Auth re-check it and carry on.
    await call("/organization/set-active", { organizationId: document.getElementById("company").value });
    follow(await call("/oauth2/continue", { postLogin: true, oauth_query: signedQuery() }));
  } catch (error) { showError(error); }
});
`;

const CONSENT_BODY = `
<p><strong id="client"></strong> wants to use your Stockroom sales data.</p>
<p id="verified" hidden></p>
<p>If you allow it, you'll be sent back to: <code id="redirect"></code></p>
<p>It asks for: <code id="scopes"></code></p>
<p id="unverified" hidden><strong>This app registered itself, so its name has not been checked.</strong> Only allow it if you started this connection yourself and the address above belongs to the app you expect (for example claude.ai or chatgpt.com).</p>
<button id="allow" type="button">Allow</button>
<button id="deny" type="button" class="secondary">Deny</button>
`;

// Anyone can register an app here (Dynamic Client Registration) and call it
// "Claude", so the name alone proves nothing. What can't be faked is where the
// approval is sent (the redirect URI, which Better Auth matches exactly) and, for
// a CIMD app, the domain its client_id was fetched from. So we show both.
const CONSENT_SCRIPT = `
const params = new URLSearchParams(location.search);
// Use a value only if it appears exactly once, so a repeated parameter can't show one value and send another.
function single(name) { const all = params.getAll(name); return all.length === 1 ? all[0] : ""; }
function hostOf(value) { try { return new URL(value).host; } catch { return ""; } }
const clientId = single("client_id");
document.getElementById("client").textContent = clientId;
document.getElementById("redirect").textContent = hostOf(single("redirect_uri")) || "(the address the app registered)";
document.getElementById("scopes").textContent = single("scope") || "(default)";
// A CIMD client_id is an https URL that we fetched the app's details from, so its domain is real.
const cimdHost = clientId.startsWith("https://") ? hostOf(clientId) : "";
if (cimdHost) {
  document.getElementById("verified").textContent = "Identified by its domain: " + cimdHost;
  document.getElementById("verified").hidden = false;
} else {
  document.getElementById("unverified").hidden = false;
}
// Show the app's registered name instead of its raw client_id when we can.
call("/oauth2/public-client?client_id=" + encodeURIComponent(clientId))
  .then((client) => { if (client.client_name) document.getElementById("client").textContent = client.client_name; })
  .catch(() => {});
async function decide(accept) {
  try { follow(await call("/oauth2/consent", { accept, oauth_query: signedQuery() })); }
  catch (error) { showError(error); }
}
document.getElementById("allow").addEventListener("click", () => decide(true));
document.getElementById("deny").addEventListener("click", () => decide(false));
`;
