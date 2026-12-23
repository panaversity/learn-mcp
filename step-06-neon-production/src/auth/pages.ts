// Minimal, accessible, CSP-friendly OAuth frontend served by this Worker.
// No Better Auth redesign: these pages only collect input and call Better Auth's
// documented /api/auth/* + /oauth2/* endpoints. All dynamic content is escaped;
// the provider re-validates everything server-side. Signed OAuth query params
// are passed back verbatim (`oauth_query`), never displayed, never logged, and
// never reconstructed; no arbitrary redirect targets are trusted.

const AUTH_BASE = "/api/auth";
const API_SIGN_IN_EMAIL = `${AUTH_BASE}/sign-in/email`;
const API_SIGN_UP_EMAIL = `${AUTH_BASE}/sign-up/email`;
const API_ORG_LIST = `${AUTH_BASE}/organization/list`;
const API_ORG_SET_ACTIVE = `${AUTH_BASE}/organization/set-active`;
const API_OAUTH_CONTINUE = `${AUTH_BASE}/oauth2/continue`;
const API_OAUTH_CONSENT = `${AUTH_BASE}/oauth2/consent`;

/** Escape a value for safe inclusion in HTML text or a double-quoted attribute. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return c;
    }
  });
}

/**
 * Extract the provider's signed OAuth query verbatim from the page URL.
 * We do NOT reconstruct or re-sign OAuth state; Better Auth verifies `sig`
 * (+ `ba_param`/`ba_iat`/`exp`) server-side before trusting it. Returns "" if absent.
 */
export function rawSignedOauthQuery(url: URL): string {
  const s = url.search;
  if (!s) return "";
  return s.startsWith("?") ? s.slice(1) : s;
}

/** True when the page carries a Better Auth signed query (`sig`) we should pass back. */
export function hasSignedOauthQuery(url: URL): boolean {
  return url.searchParams.has("sig");
}

export function htmlResponse(html: string, nonce: string, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer"); // do not leak signed OAuth query via Referer
  headers.set(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'self' data:",
    ].join("; "),
  );
  return new Response(html, { status: init?.status ?? 200, headers });
}

export function newNonce(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

const SHARED_STYLE = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: Canvas; color: CanvasText; padding: 1rem; }
  main { width: 100%; max-width: 26rem; background: Canvas; border: 1px solid GrayText; border-radius: .75rem; padding: 1.5rem; }
  h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
  p.sub { margin: 0 0 1rem; color: GrayText; font-size: .9rem; }
  label { display: block; font-weight: 600; margin: .75rem 0 .25rem; }
  input[type=email], input[type=password] { width: 100%; padding: .6rem .7rem; border: 1px solid GrayText; border-radius: .5rem; background: Field; color: FieldText; font-size: 1rem; }
  button { appearance: none; border: 1px solid transparent; border-radius: .5rem; padding: .65rem 1rem; font-size: 1rem; cursor: pointer; width: 100%; margin-top: .75rem; }
  button.primary { background: Highlight; color: HighlightText; }
  button.secondary { background: transparent; color: CanvasText; border-color: GrayText; }
  button[disabled], input[disabled] { opacity: .6; cursor: not-allowed; }
  .err { color: #b00020; background: rgba(176,0,32,.08); border: 1px solid #b00020; border-radius: .5rem; padding: .6rem .7rem; margin: .75rem 0; font-size: .9rem; }
  .ok { color: GrayText; font-size: .9rem; margin-top: .75rem; }
  ul.scopes { margin: .5rem 0 1rem; padding-left: 1.25rem; }
  ul.scopes li { margin: .2rem 0; }
  .app { font-weight: 600; }
  .hint { font-size: .82rem; color: GrayText; margin-top: .25rem; }
  @media (max-width: 30rem) { main { border: none; } }
`;

function pageShell(title: string, nonce: string, bodyHtml: string, scriptJs: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style nonce="${nonce}">${SHARED_STYLE}</style>
</head>
<body>
<main>
${bodyHtml}
</main>
<script nonce="${nonce}">"use strict";${scriptJs}</script>
</body>
</html>`;
}

/** Shared client JS: safe navigation + tiny DOM helpers. No state in web storage. */
const CLIENT_PRELUDE = `
function $(id){return document.getElementById(id);}
function setBusy(on){document.querySelectorAll("button,input").forEach(function(el){el.disabled=on;});document.body.setAttribute("aria-busy",on?"true":"false");}
function showError(msg){var e=$("err");if(e){e.textContent=msg||"Something went wrong. Please try again.";e.hidden=false;}}
function clearError(){var e=$("err");if(e){e.textContent="";e.hidden=true;}}
function safeAssign(url){if(typeof url!=="string")return;var t=url.trim();if(!t||/[\\x00-\\x1f]/.test(t))return;var target;try{target=new URL(t,window.location.origin);}catch(_){return;}if(target.protocol!=="https:"&&target.protocol!=="http:")return;window.location.assign(target.toString());}
async function postJson(url,body){var res=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(body)});var data=null;try{data=await res.json();}catch(_){data=null;}if(!res.ok){var msg=(data&&(data.error_description||data.message||data.error))||("Request failed ("+res.status+")");throw new Error(msg);}return data;}
function continuation(data){return data&&typeof data.url==="string"?data.url:null;}
`;

export interface SignInPageInput {
  oauthQuery: string; // raw signed query ("" if none)
  nonce: string;
  /** base origin for same-origin requests (display not required; relative used) */
}

export function renderSignInPage({ oauthQuery, nonce }: SignInPageInput): string {
  const hidden = oauthQuery ? `<input type="hidden" name="oauth_query" id="oauth_query" value="${escapeHtml(oauthQuery)}">` : "";
  // Carry the provider's signed query into the sign-up page so a new account can resume the same authorization.
  const signUpHref = oauthQuery ? `/sign-up?${escapeHtml(oauthQuery)}` : "/sign-up";
  const body = `
<h1>Sign in</h1>
<p class="sub">Sign in to authorize this application. Your session stays in a secure, same-origin cookie.</p>
<form id="signin" novalidate>
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" required inputmode="email" autocapitalize="none" spellcheck="false">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required minlength="1">
  <button class="primary" id="submit" type="submit">Sign in</button>
</form>
${hidden}
<div id="err" class="err" role="alert" hidden></div>
<div id="status" class="ok" role="status" aria-live="polite"></div>
<noscript><p class="err">JavaScript is required to complete this sign-in. Enable it and retry.</p></noscript>
<p class="sub">New here? <a href="${signUpHref}">Create an account</a></p>`;
  const script = `${CLIENT_PRELUDE}
(function(){
  var form=$("signin");var hidden=$("oauth_query");var status=$("status");
  form.addEventListener("submit",async function(ev){
    ev.preventDefault();clearError();
    var email=$("email").value.trim();var password=$("password").value;
    if(!email||!password){showError("Enter your email and password.");return;}
    setBusy(true);if(status)status.textContent="Signing in…";
    try{
      var body={email:email,password:password};
      var oq=hidden?hidden.value:"";
      if(oq)body.oauth_query=oq; // pass provider-signed query back; server verifies signature
      var data=await postJson(${JSON.stringify(API_SIGN_IN_EMAIL)},body);
      var url=continuation(data);
      if(url){if(status)status.textContent="Continuing…";safeAssign(url);return;}
      // Provider returned no OAuth continuation (e.g. no pending authorization). Session is set; allow retry.
      if(status)status.textContent="Signed in. No pending authorization to resume; you can close this window or retry.";
      setBusy(false);
    }catch(err){showError((err&&err.message)?err.message:"Sign-in failed. Check your email and password and try again.");if(status)status.textContent="";setBusy(false);}
  });
})();`;
  return pageShell("Sign in", nonce, body, script);
}

export interface SelectCompanyPageInput {
  oauthQuery: string;
  nonce: string;
}

export function renderSignUpPage({ oauthQuery, nonce }: SignInPageInput): string {
  const hidden = oauthQuery ? `<input type="hidden" name="oauth_query" id="oauth_query" value="${escapeHtml(oauthQuery)}">` : "";
  const signInHref = oauthQuery ? `/sign-in?${escapeHtml(oauthQuery)}` : "/sign-in";
  const body = `
<h1>Create account</h1>
<p class="sub">Create an account with an email and password. Your first sign-in gives you a personal company; a company admin can add you to theirs.</p>
<form id="signup" novalidate>
  <label for="name">Name</label>
  <input id="name" name="name" type="text" autocomplete="name" required maxlength="100">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" required inputmode="email" autocapitalize="none" spellcheck="false">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="new-password" required minlength="12">
  <button class="primary" id="submit" type="submit">Create account</button>
</form>
${hidden}
<div id="err" class="err" role="alert" hidden></div>
<div id="status" class="ok" role="status" aria-live="polite"></div>
<noscript><p class="err">JavaScript is required to create an account. Enable it and retry.</p></noscript>
<p class="sub">Already have an account? <a href="${signInHref}">Sign in</a></p>`;
  const script = `${CLIENT_PRELUDE}
(function(){
  var form=$("signup");var status=$("status");
  form.addEventListener("submit",async function(ev){
    ev.preventDefault();clearError();
    var name=$("name").value.trim();var email=$("email").value.trim();var password=$("password").value;
    if(!name||!email||!password){showError("Enter your name, email and password.");return;}
    if(password.length<12){showError("Password must be at least 12 characters.");return;}
    setBusy(true);if(status)status.textContent="Creating account…";
    try{
      await postJson(${JSON.stringify(API_SIGN_UP_EMAIL)},{name:name,email:email,password:password});
      // Sign-up sets a session cookie, so a pending authorization can continue straight to the company picker.
      var oq=$("oauth_query")?$("oauth_query").value:"";
      if(oq){if(status)status.textContent="Continuing…";safeAssign("/select-company?"+oq);return;}
      if(status)status.textContent="Account created. You can sign in now.";
      form.reset();setBusy(false);
    }catch(err){showError((err&&err.message)?err.message:"Could not create the account. Try again.");if(status)status.textContent="";setBusy(false);}
  });
})();`;
  return pageShell("Create account", nonce, body, script);
}

export function renderSelectCompanyPage({ oauthQuery, nonce }: SelectCompanyPageInput): string {
  const hidden = oauthQuery ? `<input type="hidden" id="oauth_query" value="${escapeHtml(oauthQuery)}">` : "";
  const body = `
<h1>Choose a company</h1>
<p class="sub">Select which company to act for. Only companies you are a member of are listed.</p>
<div id="err" class="err" role="alert" hidden></div>
<div id="list" role="group" aria-label="Companies you belong to"></div>
<button class="secondary" id="retry" type="button" hidden>Retry</button>
<div id="status" class="ok" role="status" aria-live="polite"></div>
${hidden}`;
  const script = `${CLIENT_PRELUDE}
(function(){
  var list=$("list");var status=$("status");var hidden=$("oauth_query");var retry=$("retry");
  function oq(){return hidden?hidden.value:"";}
  async function load(){
    clearError();if(status)status.textContent="Loading companies…";list.textContent="";
    try{
      var res=await fetch(${JSON.stringify(API_ORG_LIST)},{credentials:"same-origin",headers:{"Accept":"application/json"}});
      if(res.status===401||res.status===403){showError("You are not signed in. Please sign in again.");if(status)status.textContent="";retry.hidden=true;return;}
      if(!res.ok)throw new Error("Could not load your companies ("+res.status+").");
      var orgs=await res.json();
      if(!Array.isArray(orgs))orgs=[];
      if(status)status.textContent="";
      if(orgs.length===0){showError("You are not a member of any company.");retry.hidden=false;return;}
      orgs.forEach(function(org){
        if(!org||typeof org.id!=="string")return;
        var b=document.createElement("button");b.type="button";b.className="secondary";
        b.textContent=org.name?String(org.name):org.id; // textContent => no HTML injection
        b.addEventListener("click",function(){choose(org.id);});
        list.appendChild(b);
      });
    }catch(err){showError((err&&err.message)?err.message:"Could not load your companies. Please try again.");retry.hidden=false;if(status)status.textContent="";}
  }
  async function choose(organizationId){
    clearError();setBusy(true);if(status)status.textContent="Selecting company…";
    try{
      // Server re-checks membership; an arbitrary organizationId is rejected.
      await postJson(${JSON.stringify(API_ORG_SET_ACTIVE)},{organizationId:organizationId});
      // Resume OAuth using provider-saved signed state; do NOT reconstruct it.
      var body={postLogin:true};var query=oq();if(query)body.oauth_query=query;
      var data=await postJson(${JSON.stringify(API_OAUTH_CONTINUE)},body);
      var url=continuation(data);
      if(!url)throw new Error("Could not continue authorization. Please try again.");
      safeAssign(url);
    }catch(err){showError((err&&err.message)?err.message:"Could not select this company. Please try again.");if(status)status.textContent="";setBusy(false);load();}
  }
  retry.addEventListener("click",load);
  load();
})();`;
  return pageShell("Choose a company", nonce, body, script);
}

export interface ConsentPageInput {
  oauthQuery: string;
  nonce: string;
  clientId: string;
  clientName: string | null;
  scopes: string[]; // names only; never client-supplied descriptions
  hasScopeParam: boolean;
}

export function renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes }: ConsentPageInput): string {
  const hidden = oauthQuery ? `<input type="hidden" id="oauth_query" value="${escapeHtml(oauthQuery)}">` : "";
  const appLabel = clientName ? escapeHtml(clientName) : escapeHtml(clientId);
  const scopeItems = scopes.length
    ? `<ul class="scopes">${scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
    : `<p class="hint">No specific scopes requested.</p>`;
  const body = `
<h1>Authorize access</h1>
<p class="sub">Allow <span class="app">${appLabel}</span>${clientName ? ` (${escapeHtml(clientId)})` : ""} to access your account?</p>
<p class="sub">Requested scopes:</p>
${scopeItems}
<div id="err" class="err" role="alert" hidden></div>
<div class="actions">
  <button class="primary" id="accept" type="button">Allow</button>
  <button class="secondary" id="deny" type="button">Deny</button>
</div>
<div id="status" class="ok" role="status" aria-live="polite"></div>
${hidden}`;
  const script = `${CLIENT_PRELUDE}
(function(){
  var hidden=$("oauth_query");var status=$("status");var acceptBtn=$("accept");var denyBtn=$("deny");
  function oq(){return hidden?hidden.value:"";}
  async function decide(accept){
    clearError();setBusy(true);if(status)status.textContent=accept?"Authorizing…":"Denying…";
    try{
      // accept MUST be explicit; never silently bypass consent. No scope/redirect overrides sent.
      var body={accept:accept===true};var query=oq();if(query)body.oauth_query=query;
      var data=await postJson(${JSON.stringify(API_OAUTH_CONSENT)},body);
      var url=continuation(data);
      if(!url)throw new Error("Could not complete authorization. Please try again.");
      safeAssign(url);
    }catch(err){showError((err&&err.message)?err.message:"Authorization failed. Please try again.");if(status)status.textContent="";setBusy(false);}
  }
  acceptBtn.addEventListener("click",function(){decide(true);});
  denyBtn.addEventListener("click",function(){decide(false);});
})();`;
  return pageShell("Authorize access", nonce, body, script);
}
