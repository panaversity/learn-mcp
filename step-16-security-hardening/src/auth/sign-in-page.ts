// Step 07: minimal, dependency-free, self-contained HTML sign-in page for a browser.
//
// There is no frontend framework in this step; this is the smallest page that reuses the EXISTING Better Auth
// endpoints. It does not weaken auth: sign-in is `POST /api/auth/sign-in/email` (session cookie set by Better Auth);
// `emailAndPassword.requireEmailVerification=true`, so an UNVERIFIED user gets `EMAIL_NOT_VERIFIED`. The page can
// request a verification email via `POST /api/auth/send-verification-email` (callbackURL back here). No secret,
// token or connection string is rendered. No org/user id is accepted. This server sends NO email in production;
// in development/test, messages are captured by `src/auth/email.ts` (not a production provider).
export const SIGN_IN_PAGE = "/sign-in";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Render the sign-in page. `oauthQuery` is a raw signed OAuth query ("" if none); escaped. */
export function renderSignInPage(oauthQuery: string | null): string {
  const hiddenOauthQuery = oauthQuery ? `<input type="hidden" id="oauth_query" name="oauth_query" value="${esc(oauthQuery)}">` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#111}
  label{display:block;margin:.6rem 0 .2rem}input{width:100%;padding:.5rem;box-sizing:border-box}
  button{font-size:1rem;padding:.55rem 1rem;cursor:pointer;margin-top:.8rem}
  .msg{margin:1rem 0;padding:.75rem 1rem;border-radius:.4rem;border:1px solid #ccc;white-space:pre-wrap}
  .ok{border-color:#2a7;background:#eefaf1}.err{border-color:#c33;background:#fdeeee}.muted{color:#555}
</style>
</head>
<body>
<h1>Sign in</h1>
<p class="muted">Sign in with your email and password. <strong>Verified email required</strong> for invitation
acceptance and company features. No company or user can be chosen here.</p>

<form id="signin">
  <label>Email <input id="email" type="email" required autocomplete="email"></label>
  <label>Password <input id="password" type="password" required autocomplete="current-password" minlength="12"></label>
  ${hiddenOauthQuery}
  <button type="submit">Sign in</button>
</form>
<button id="resend" type="button" hidden>Email me a verification link</button>
<div id="state" class="msg muted" hidden></div>

<script>
(function () {
  var params = new URLSearchParams(window.location.search);
  var callback = params.get("callbackURL") || "${SIGN_IN_PAGE}";
  var stateEl = document.getElementById("state");
  var resend = document.getElementById("resend");
  var emailEl = document.getElementById("email");
  function show(kind, text){ stateEl.hidden=false; stateEl.className="msg "+kind; stateEl.textContent=text; }
  // open-redirect guard for plain in-app returns
  function safeCallback(c){ return (typeof c==="string" && c.charAt(0)==="/" && c.charAt(1)!=="/") ? c : "${SIGN_IN_PAGE}"; }
  callback = safeCallback(callback);
  // OAuth/provider continuation targets can be same-origin relative OR https connector callbacks.
  function safeAssign(url){ if(typeof url!=="string")return; var t=url.trim(); if(!t||/[\\x00-\\x1f]/.test(t))return; var target; try{target=new URL(t,window.location.origin);}catch(_){return;} if(target.protocol!=="https:"&&target.protocol!=="http:")return; window.location.assign(target.toString()); }
  function continuation(data){ return data && typeof data.url==="string" ? data.url : null; }
  var oauthHidden = document.getElementById("oauth_query");
  var oauthQuery = oauthHidden ? oauthHidden.value : "";

  document.getElementById("signin").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var email = emailEl.value; var password = document.getElementById("password").value;
    var body = { email: email, password: password };
    if (oauthQuery) body.oauth_query = oauthQuery; else body.callbackURL = callback;
    fetch("/api/auth/sign-in/email", { method:"POST", credentials:"same-origin", headers:{"content-type":"application/json"},
      body: JSON.stringify(body) })
      .then(function (r){ return r.json().then(function(b){ return {status:r.status, body:b}; }); })
      .then(function (res){
        if (res.status >= 200 && res.status < 300 && res.body && res.body.user) {
          var verified = !!res.body.user.emailVerified;
          if (verified) {
            var url = continuation(res.body);
            if (url) { show("ok","Signed in. Returning..."); safeAssign(url); return; }
            if (oauthQuery) { show("err","Signed in, but no OAuth continuation was returned. Retry the connector."); return; }
            show("ok","Signed in. Returning..."); window.location.assign(safeCallback(callback));
          }
          else { show("err","Signed in, but your email is NOT verified. Request a verification link."); resend.hidden=false; }
        } else if (res.body && (res.body.code==="EMAIL_NOT_VERIFIED")) {
          show("err","Email not verified. Request a verification link, then return."); resend.hidden=false;
        } else {
          show("err","Sign-in failed: " + ((res.body && (res.body.message||res.body.code)) || "invalid email or password"));
        }
      })
      .catch(function(){ show("err","Network error. Try again."); });
  });

  resend.addEventListener("click", function () {
    var email = emailEl.value; if (!email) { show("err","Enter your email first."); return; }
    fetch("/api/auth/send-verification-email", { method:"POST", credentials:"same-origin", headers:{"content-type":"application/json"},
      body: JSON.stringify({ email: email, callbackURL: callback }) })
      .then(function (r){ return r.json().catch(function(){return{};}); })
      .then(function(){ show("muted","If that account exists and is unverified, a verification link was generated. (Development: captured locally; no email is sent.)"); })
      .catch(function(){ show("err","Could not request verification. Try again."); });
  });
})();
</script>
</body>
</html>`;
}

