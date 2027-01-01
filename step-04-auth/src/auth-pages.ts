const LOGIN_HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Learn MCP - Sign in</title>
<style>
body{font-family:Arial,sans-serif;background:#f4f5f7;margin:0;padding:30px}
main{max-width:420px;margin:40px auto;background:white;padding:28px;border-radius:12px}
h1{font-size:24px}p{color:#555}
input,button{box-sizing:border-box;width:100%;padding:12px;margin:8px 0;border-radius:6px}
input{border:1px solid #ccc}
button{border:0;background:#222;color:white;cursor:pointer}
button.secondary{background:#666}
#message{color:#b42318;white-space:pre-wrap}
.hidden{display:none}
</style>
</head>
<body>
<main>
<h1>Learn MCP</h1>
<p>Sign in to continue securely.</p>
<div id="message" role="alert"></div>
<form id="login">
<input name="email" type="email" placeholder="Email address" required>
<input name="password" type="password" placeholder="Password" required>
<button type="submit">Sign in</button>
</form>
<hr>
<form id="signup" class="hidden">
<input name="name" placeholder="Full name" required>
<input name="email" type="email" placeholder="Email address" required>
<input name="password" type="password" placeholder="Password" minlength="8" required>
<button type="submit">Create account</button>
</form>
<button id="toggle" class="secondary" type="button">Create a new account</button>
</main>
<script>
const oauthQuery = window.location.search.slice(1);
const message = document.getElementById("message");
const login = document.getElementById("login");
const signup = document.getElementById("signup");
const toggle = document.getElementById("toggle");

async function post(path, data) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(data)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.message || result.error_description || result.error || "Request failed.");
  }
  return result;
}

async function continueOAuth(action) {
  if (!oauthQuery) throw new Error("OAuth request information is missing. Please restart the connection.");
  const result = await post("/api/auth/oauth2/continue", {
    oauth_query: oauthQuery,
    [action]: true
  });
  if (result.url) {
    window.location.assign(result.url);
    return;
  }
  throw new Error("Authentication succeeded, but the authorization server did not return a redirect URL.");
}

login.addEventListener("submit", async event => {
  event.preventDefault();
  message.textContent = "Signing in...";
  const form = new FormData(login);
  try {
    await post("/api/auth/sign-in/email", {
      email: form.get("email"),
      password: form.get("password"),
      rememberMe: true
    });
    await continueOAuth("postLogin");
  } catch (error) {
    message.textContent = error.message;
  }
});

signup.addEventListener("submit", async event => {
  event.preventDefault();
  message.textContent = "Creating account...";
  const form = new FormData(signup);
  try {
    await post("/api/auth/sign-up/email", {
      name: form.get("name"),
      email: form.get("email"),
      password: form.get("password")
    });
    await continueOAuth("created");
  } catch (error) {
    message.textContent = error.message;
  }
});

toggle.addEventListener("click", () => {
  login.classList.toggle("hidden");
  signup.classList.toggle("hidden");
  message.textContent = "";
  toggle.textContent = signup.classList.contains("hidden")
    ? "Create a new account"
    : "Back to sign in";
});
</script>
</body>
</html>`;

const CONSENT_HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Learn MCP - Permission</title>
<style>
body{font-family:Arial,sans-serif;background:#f4f5f7;margin:0;padding:30px}
main{max-width:440px;margin:60px auto;background:white;padding:28px;border-radius:12px}
button{width:100%;padding:12px;margin:8px 0;border:0;border-radius:6px;background:#222;color:white;cursor:pointer}
button.secondary{background:#666}
#message{color:#b42318;white-space:pre-wrap}
</style>
</head>
<body>
<main>
<h1>Permission request</h1>
<p>An application is requesting permission to access your Learn MCP account.</p>
<p>Review the requested permissions before continuing.</p>
<p id="scopes"></p>
<div id="message" role="alert"></div>
<button id="approve">Approve access</button>
<button id="deny" class="secondary">Deny access</button>
</main>
<script>
const oauthQuery = window.location.search.slice(1);
const params = new URLSearchParams(oauthQuery);
const scopes = params.get("scope");
document.getElementById("scopes").textContent =
  "Requested permissions: " + (scopes || "As specified by the authorization request");

const message = document.getElementById("message");

async function decide(accept) {
  message.textContent = "Processing your decision...";
  try {
    if (!oauthQuery) throw new Error("OAuth request information is missing. Please restart the connection.");

    const response = await fetch("/api/auth/oauth2/consent", {
      method: "POST",
      credentials: "same-origin",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({accept, oauth_query: oauthQuery})
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || result.error_description || result.error || "Consent request failed.");
    }
    if (result.url) {
      window.location.assign(result.url);
      return;
    }
    throw new Error("The authorization server did not return a redirect URL.");
  } catch (error) {
    message.textContent = error.message;
  }
}

document.getElementById("approve").addEventListener("click", () => decide(true));
document.getElementById("deny").addEventListener("click", () => decide(false));
</script>
</body>
</html>`;

export function handleAuthPage(request: Request): Response | null {
    const url = new URL(request.url);

    if (url.pathname !== "/login" && url.pathname !== "/consent") {
        return null;
    }

    if (request.method !== "GET") {
        return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
        });
    }

    return new Response(
        url.pathname === "/login" ? LOGIN_HTML : CONSENT_HTML,
        {
            headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
            },
        },
    );
}
