import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import { getAuthAdapter } from "./auth-adapter";
import { auth } from "./auth";

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // Defense in depth for pages with inline scripts: no external loads, and an
  // injected script can only talk back to this origin.
  "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
};

type SessionLike = {
  user?: { email?: unknown; emailVerified?: unknown };
  session?: { activeOrganizationId?: unknown };
} | null;

type InvitationRecord = {
  id: string;
  email: string;
  status: string;
  expiresAt: unknown;
};

type OrganizationRecord = { name: string };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    };
    return entities[character] ?? character;
  });
}

function signedOAuthQuery(search: string): string {
  const params = new URLSearchParams(search);
  const signedNames = new Set(params.getAll("ba_param"));
  if (!params.has("sig") || signedNames.size === 0) return "";

  const signed = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) {
      signed.append(key, value);
    }
  }
  return signed.toString();
}

function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") return new Date(value).getTime();
  return Number.NaN;
}

function htmlPage(title: string, heading: string, body: string): string {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><main><h1>${escapeHtml(heading)}</h1>${body}</main></html>`;
}

type InvitationContext =
  | { status: 200; email: string; companyName: string; organizationId: string }
  | { status: 401; message: string }
  | { status: 403; message: string; currentEmail: string; invitedEmail: string }
  | { status: 400; message: string };

async function acceptInvitationContext(request: Request, invitationId: string): Promise<InvitationContext> {
  const session = await auth.api.getSession({ headers: request.headers }) as SessionLike;
  const email = normalizeEmail(session?.user?.email);
  if (!session?.user || !email) {
    return { status: 401, message: "Sign in with the invited email before accepting this invitation." };
  }

  const adapter = await getAuthAdapter();
  const invitation = await adapter.findOne<InvitationRecord>({
    model: "invitation",
    where: [{ field: "id", value: invitationId }]
  });
  if (!invitation || invitation.status !== "pending") {
    return { status: 400, message: "This invitation link is no longer valid (it may already have been accepted)." };
  }
  const expiresAt = toEpochMs(invitation.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return { status: 400, message: "This invitation has expired." };
  }
  if (normalizeEmail(invitation.email) !== email) {
    return { status: 403, message: "This invitation was sent to a different email address.", currentEmail: email, invitedEmail: invitation.email };
  }
  const organization = invitation as InvitationRecord & { organizationId?: unknown };
  const organizationId = typeof organization.organizationId === "string" ? organization.organizationId : "";
  const company = organizationId
    ? await adapter.findOne<OrganizationRecord>({ model: "organization", where: [{ field: "id", value: organizationId }] })
    : null;
  return { status: 200, email, companyName: company?.name ?? "this company", organizationId };
}

const SIGN_IN_HTML = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Stockroom Inventory</title>
<main><h1>Sign in to Stockroom Inventory</h1>
<p>Use an email and password to sign in or create your account.</p>
<form id="auth-form">
  <label>Name <input name="name" autocomplete="name" maxlength="100"></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button type="submit" id="submit">Sign in</button>
</form>
<button type="button" id="mode">Create an account</button>
<p id="message" role="status"></p></main>
<script>
function signedOAuthQuery(search){const params=new URLSearchParams(search);const names=new Set(params.getAll('ba_param'));if(!params.has('sig')||names.size===0)return '';const signed=new URLSearchParams();for(const [key,value] of params){if(key==='sig'||key==='ba_param'||names.has(key))signed.append(key,value);}return signed.toString();}
const form=document.querySelector('#auth-form'), button=document.querySelector('#submit'), mode=document.querySelector('#mode'), message=document.querySelector('#message');
const callbackPath=__CALLBACK_PATH__;
let signingUp=false;
function query(){return signedOAuthQuery(location.search);}
function setMode(signup){signingUp=signup;form.elements.name.required=signup;form.elements.name.hidden=!signup;button.textContent=signup?'Create account':'Sign in';mode.textContent=signup?'I already have an account':'Create an account';}
mode.addEventListener('click',()=>setMode(!signingUp));
setMode(new URLSearchParams(location.search).get('mode')==='signup');
form.addEventListener('submit',async(event)=>{event.preventDefault();button.disabled=true;message.textContent='Working…';const data=Object.fromEntries(new FormData(form));const oauth_query=query();try{const response=await fetch('/api/auth/'+(signingUp?'sign-up/email':'sign-in/email'),{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},credentials:'same-origin',body:JSON.stringify({...data,callbackURL:location.origin+callbackPath,...(oauth_query?{oauth_query}:{})})});const result=await response.json();if(!response.ok)throw new Error(result.message||result.error||'Sign-in failed.');location.assign(result.url||callbackPath);}catch(error){message.textContent=error instanceof Error?error.message:'Sign-in failed.';button.disabled=false;}});
</script></html>`;

/**
 * The redirect is reflected into a script, so only a plain same-origin path is
 * allowed: no markup, quotes, backslash, spaces or control characters.
 */
function safeRedirectPath(request?: Request): string {
  const raw = request ? new URL(request.url).searchParams.get("redirect") ?? "/sign-in" : "/sign-in";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/sign-in";
  return /^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]*$/.test(raw) ? raw : "/sign-in";
}

export function signInPageResponse(request?: Request): Response {
  const callbackPath = request ? safeRedirectPath(request) : "/sign-in";
  // JSON, with "<" escaped: JSON.stringify alone would let a value close the
  // surrounding <script> tag.
  const embedded = JSON.stringify(callbackPath).replace(/</g, "\\u003c");
  const html = SIGN_IN_HTML.replace("__CALLBACK_PATH__", embedded);
  return new Response(html, { headers: HTML_HEADERS });
}

export async function acceptInvitationPageResponse(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const invitationId = url.searchParams.get("invitationId")?.trim() ?? "";
  if (!invitationId || invitationId.length > 128) {
    return new Response(htmlPage("Invitation", "Invalid invitation", "<p>This invitation link is missing its ID.</p>"), { status: 400, headers: HTML_HEADERS });
  }

  if (request.method === "POST") {
    const form = await request.formData().catch(() => null);
    const submittedId = form?.get("invitationId");
    if (typeof submittedId !== "string" || submittedId !== invitationId) {
      return new Response(htmlPage("Invitation", "Invalid invitation", "<p>The form did not match this invitation.</p>"), { status: 400, headers: HTML_HEADERS });
    }
  }

  const context = await acceptInvitationContext(request, invitationId);
  if (context.status !== 200) {
    if (context.status === 401) {
      const signIn = `/sign-in?redirect=${encodeURIComponent(url.pathname + url.search)}`;
      const signUp = `${signIn}&mode=signup`;
      const body = `<p>${escapeHtml(context.message)}</p><p><a href="${escapeHtml(signIn)}">Sign in</a> &nbsp; <a href="${escapeHtml(signUp)}">Create an account</a></p>`;
      return new Response(htmlPage("Invitation", "Sign in required", body), { status: 401, headers: HTML_HEADERS });
    }
    if (context.status === 403) {
      const signIn = `/sign-in?redirect=${encodeURIComponent(url.pathname + url.search)}`;
      const switchTarget = JSON.stringify(signIn).replace(/</g, "\\u003c");
      const body = `<p>You are signed in as <strong>${escapeHtml(context.currentEmail)}</strong>, but this invitation is for <strong>${escapeHtml(context.invitedEmail)}</strong>.</p>
<p>Sign out and use <strong>${escapeHtml(context.invitedEmail)}</strong> to accept it.</p>
<button type="button" id="switch-account">Sign out and switch account</button><p id="message" role="status"></p>
<script>document.querySelector('#switch-account').addEventListener('click',async()=>{try{await fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},credentials:'same-origin',body:'{}'});}catch(e){}location.assign(${switchTarget});});</script>`;
      return new Response(htmlPage("Invitation", "Wrong account", body), { status: 403, headers: HTML_HEADERS });
    }
    const body = `<p>${escapeHtml(context.message)}</p>`;
    return new Response(htmlPage("Invitation", "Invitation unavailable", body), { status: 400, headers: HTML_HEADERS });
  }

  if (request.method === "POST") {
    try {
      await auth.api.acceptInvitation({
        body: { invitationId },
        headers: request.headers
      });
      if (context.organizationId) {
        try {
          await auth.api.setActiveOrganization({ body: { organizationId: context.organizationId }, headers: request.headers });
        } catch {
          // Membership is already saved; the user can still choose this company on the consent page.
        }
      }
      const body = `<p>You joined ${escapeHtml(context.companyName)} as ${escapeHtml(context.email)}.</p><p>Return to Claude or ChatGPT and reconnect so this company is used for the connection. If you belong to more than one company, you can also pick it in the consent screen.</p>`;
      return new Response(htmlPage("Invitation", "Invitation accepted", body), { headers: HTML_HEADERS });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "Could not accept this invitation.";
      const body = `<p>${escapeHtml(message)}</p><p><a href="${escapeHtml(url.pathname + url.search)}">Try again</a></p>`;
      return new Response(htmlPage("Invitation", "Invitation", body), { status: 400, headers: HTML_HEADERS });
    }
  }

  const body = `<p>Accept the invitation to <strong>${escapeHtml(context.companyName)}</strong> as <strong>${escapeHtml(context.email)}</strong>.</p>
  <p>The server does not send invitation email. Ask an admin for this link out of band.</p>
  <form method="post"><input type="hidden" name="invitationId" value="${escapeHtml(invitationId)}"><button type="submit">Accept invitation</button></form>`;
  return new Response(htmlPage("Invitation", "Accept invitation", body), { headers: HTML_HEADERS });
}

export async function consentPageResponse(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const params = url.searchParams;
  const signedNames = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const oauthQuery = new URLSearchParams(
    [...params].filter(([key]) => signedNames.has(key))
  ).toString();
  const verified = await verifyOAuthQueryParams(oauthQuery, env.BETTER_AUTH_SECRET);
  const clientId = verified ? new URLSearchParams(oauthQuery).get("client_id") : null;

  if (!verified || !clientId) {
    return new Response("Invalid or expired authorization request.", { status: 400 });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Sign in before approving this connector.", { status: 401 });
  const organizations = await env.AUTH_DB.prepare(
    "SELECT organization.id AS id, organization.name AS name FROM member INNER JOIN organization ON organization.id = member.organizationId WHERE member.userId = ? ORDER BY organization.createdAt"
  ).bind(session.user.id).all<{ id: string; name: string }>();
  const companies = organizations.results ?? [];
  if (companies.length === 0) return new Response("Your account has no company membership to connect.", { status: 403 });
  const selectedOrgId = companies.some((company) => company.id === session.session.activeOrganizationId)
    ? session.session.activeOrganizationId
    : companies[0]!.id;

  try {
    const client = await auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: request.headers
    });
    const query = new URLSearchParams(oauthQuery);
    const redirectUri = query.get("redirect_uri") ?? "";
    let redirectLabel = redirectUri;
    try {
      const redirectUrl = new URL(redirectUri);
      redirectLabel = redirectUrl.host || redirectUrl.href;
    } catch {
      // Native-app callback URIs may use a private-use scheme rather than an HTTPS host.
    }
    const scopes = (query.get("scope") ?? "").split(/\s+/).filter(Boolean);
    const companyOptions = companies.map((company) =>
      `<option value="${escapeHtml(company.id)}"${company.id === selectedOrgId ? " selected" : ""}>${escapeHtml(company.name)}</option>`
    ).join("");

    const page = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Approve connector access</title><main><h1>Approve access</h1>
<p>This client says its name is <strong>${escapeHtml(client.client_name ?? "Unknown client")}</strong>. Client names are not verified.</p>
<p>Authorization will return to <strong>${escapeHtml(redirectLabel)}</strong>.</p>
<p>Requested access: ${escapeHtml(scopes.join(", ") || "basic sign-in")}</p>
<label>Company to connect <select id="company">${companyOptions}</select></label>
<button id="approve">Approve</button> <button id="deny">Deny</button><p id="message" role="status"></p>
<input id="oauth-query" type="hidden" value="${escapeHtml(oauthQuery)}"></main>
<script>
async function decide(accept){const message=document.querySelector('#message');for(const button of document.querySelectorAll('button'))button.disabled=true;try{if(accept){const active=await fetch('/api/auth/organization/set-active',{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},credentials:'same-origin',body:JSON.stringify({organizationId:document.querySelector('#company').value})});const activeResult=await active.json();if(!active.ok)throw new Error(activeResult.message||'Could not select this company.');}const response=await fetch('/api/auth/oauth2/consent',{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},credentials:'same-origin',body:JSON.stringify({accept,oauth_query:document.querySelector('#oauth-query').value})});const result=await response.json();if(!response.ok)throw new Error(result.message||result.error||'Could not save consent.');if(result.url)location.assign(result.url);else message.textContent='Consent recorded. Return to your connector.';}catch(error){message.textContent=error instanceof Error?error.message:'Could not save consent.';for(const button of document.querySelectorAll('button'))button.disabled=false;}}
document.querySelector('#approve').addEventListener('click',()=>decide(true));document.querySelector('#deny').addEventListener('click',()=>decide(false));
</script></html>`;

    return new Response(page, { headers: HTML_HEADERS });
  } catch {
    return new Response("Sign in before approving this connector.", { status: 401 });
  }
}
