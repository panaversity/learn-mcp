import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { createAuth } from "./auth";
import type { InventoryEnv } from "./inventory-tools";
import { registerInventoryTools } from "./inventory-tools";
import { registerStockroomExtras } from "./stockroom-extras";
import { registerStockroomUi } from "./stockroom-ui";
import authFlowBundle from "./ui/dist/auth-flow.txt";

export interface Env extends InventoryEnv {}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

function createServer(env: Env) {
  const stateKey = new TextEncoder().encode(env.BETTER_AUTH_SECRET ?? "").slice(0, 32);
  const movementStateCodec = createRequestStateCodec<{ purpose: "stock_movement_confirmation"; organizationId: string; operationId: string; argsHash: string }>({
    key: stateKey,
    ttlSeconds: 300,
    bind: (ctx) => {
      const authInfo = ctx.http?.authInfo as (AuthInfo & { extra?: { subject?: string } }) | undefined;
      return [ctx.mcpReq.method, authInfo?.clientId ?? "", authInfo?.extra?.subject ?? ""].join("|");
    },
  });
  const server = new McpServer(
    { name: "stockroom-inventory", version: "0.4.0" },
    { requestState: { verify: movementStateCodec.verify } },
  );
  server.registerTool(
    "health_check",
    {
      description: "Check whether the authenticated Stockroom Inventory MCP service is responding.",
      inputSchema: z.object({}),
    },
    async () => ({
      resultType: "complete",
      content: [{
        type: "text",
        text: "Stockroom Inventory MCP service is running. Business tools are pending tenant provisioning.",
      }],
    }),
  );
  registerInventoryTools(server, env, movementStateCodec);
  registerStockroomExtras(server, env);
  registerStockroomUi(server);
  return server;
}

function toAuthInfo(request: Request, claims: Record<string, unknown>): AuthInfo {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.replace(/^(Bearer|DPoP)\s+/i, "");
  const subject = typeof claims.sub === "string" ? claims.sub : "";
  const clientId =
    (typeof claims.azp === "string" && claims.azp) ||
    (typeof claims.client_id === "string" && claims.client_id) ||
    subject;
  const scopeClaim = claims.scope;
  const scopes = Array.isArray(scopeClaim)
    ? scopeClaim.filter((scope): scope is string => typeof scope === "string")
    : typeof scopeClaim === "string" ? scopeClaim.split(/\s+/).filter(Boolean) : [];
  const expiresAt = typeof claims.exp === "number" ? claims.exp : undefined;
  if (!token || !subject || !clientId || !expiresAt) {
    throw new Error("INVALID_AUTH_CONTEXT: required verified access-token claims are missing");
  }
  return { token, clientId, scopes, expiresAt, extra: { subject } } as AuthInfo;
}

function htmlEscape(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

function page(title: string, body: string, script: string, moduleScript?: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)}</title>
    <style>
      *{box-sizing:border-box}body{margin:0;min-height:100vh;background:#0b1220;color:#e5edf7;font:16px system-ui;display:grid;place-items:center;padding:24px}
      main{width:min(100%,440px);background:#121d30;border:1px solid #26364f;border-radius:18px;padding:28px}
      h1{font-size:24px;margin:0 0 8px}p{color:#b4c3d8;line-height:1.5}label{display:block;margin:14px 0 6px;color:#dce7f5}
      input{width:100%;padding:12px;border-radius:9px;border:1px solid #40516b;background:#0b1220;color:white}
      button{width:100%;margin-top:18px;padding:13px;border:0;border-radius:9px;background:#38bdf8;color:#082032;font-weight:700;cursor:pointer}
      button.secondary{background:#26364f;color:#e5edf7}small{color:#9fb0c6}#error{color:#fca5a5;white-space:pre-wrap}
      ul{padding-left:22px;color:#d3deed}a{color:#7dd3fc}
    </style><main>${body}</main>${moduleScript ? `<script type="module">${moduleScript}</script>` : ""}<script>${script}</script></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } },
  );
}

function signInPage(): Response {
  const body = `
    <h1>Sign in to Stockroom</h1><p>Sign in to continue connecting your inventory workspace.</p>
    <form id="login"><label>Email</label><input name="email" type="email" autocomplete="username" required>
    <label>Password</label><input name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Sign in</button></form>
    <p><small>New to Stockroom? <a href="/sign-up">Create an account</a></small></p><p id="error" role="alert"></p>`;
  const script = `
    document.getElementById("login").addEventListener("submit",async e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      try{
        const result=await window.stockroomAuth.signIn(String(f.get("email")),String(f.get("password")));
        if(result.error)throw new Error(result.error.message||"Sign-in failed");
        if(!location.search)location.assign("/onboarding");
      }catch(err){document.getElementById("error").textContent=err.message;}
    });
  `;
  return page("Sign in · Stockroom", body, script, authFlowBundle);
}

function signUpPage(): Response {
  const body = `
    <h1>Create your Stockroom account</h1><p>Use your work email to create an account. Organization membership is required before inventory data is available.</p>
    <form id="signup"><label>Name</label><input name="name" autocomplete="name" required>
    <label>Email</label><input name="email" type="email" autocomplete="email" required>
    <label>Password</label><input name="password" type="password" minlength="10" autocomplete="new-password" required>
    <button type="submit">Create account</button></form><p id="error" role="alert"></p>`;
  const script = `
    document.getElementById("signup").addEventListener("submit",async e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      try{
        const result=await window.stockroomAuth.signUp(String(f.get("name")),String(f.get("email")),String(f.get("password")));
        if(result.error)throw new Error(result.error.message||"Sign-up failed");
        if(location.search){
          const continued=await window.stockroomAuth.continueAfterSignUp();
          if(continued.error)throw new Error(continued.error.message||"Could not continue OAuth authorization");
        }else location.assign("/onboarding");
      }catch(err){document.getElementById("error").textContent=err.message;}
    });
  `;
  return page("Create account · Stockroom", body, script, authFlowBundle);
}

function onboardingPage(): Response {
  const body = `
    <h1>Your Stockroom workspace</h1>
    <p>Create a company workspace. The creator becomes its manager. Each workspace gets a separate Neon tenant automatically.</p>
    <form id="organization-form">
      <label>Company / organization name</label><input name="name" minlength="2" maxlength="160" required>
      <label>Workspace URL slug</label><input name="slug" pattern="[a-z0-9-]+" required>
      <button type="submit">Create workspace</button>
    </form>
    <h2>Your organizations</h2><div id="organizations"><p class="muted">Loading…</p></div>
    <p id="error" role="alert"></p>`;
  const script = `
    const errorNode=document.getElementById("error");
    const esc=(v)=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    async function api(path,method="GET",body){
      const r=await fetch("/api/auth/"+path,{method,credentials:"include",headers:{"content-type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(d.message||d.error||"Request failed ("+r.status+")");
      return d;
    }
    async function load(){
      try{
        const d=await api("organization/list");
        const orgs=Array.isArray(d)?d:(Array.isArray(d.data)?d.data:[]);
        document.getElementById("organizations").innerHTML=orgs.length?orgs.map(o=>
          '<article class="order"><div><h2>'+esc(o.name)+'</h2><p class="muted">Role: '+esc(o.role||"member")+'</p><small>Organization ID: '+esc(o.id)+'</small></div></article>'
        ).join(""):"<p class='muted'>No workspaces yet. Create your first one above.</p>";
      }catch(e){
        if(String(e.message).includes("401"))location.assign("/sign-in");
        else errorNode.textContent=e.message;
      }
    }
    document.querySelector('[name="name"]').addEventListener("input",e=>{
      const slug=document.querySelector('[name="slug"]');
      if(!slug.dataset.edited)slug.value=e.target.value.toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
    });
    document.querySelector('[name="slug"]').addEventListener("input",e=>e.target.dataset.edited="true");
    document.getElementById("organization-form").addEventListener("submit",async e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      try{
        await api("organization/create","POST",{name:String(f.get("name")),slug:String(f.get("slug")),keepCurrentActiveOrganization:true});
        errorNode.textContent="Workspace created and inventory tenant provisioned.";
        await load();
      }catch(err){errorNode.textContent=err.message;}
    });
    load();
  `;
  return page("Your Stockroom workspace", body, script);
}

async function consentPage(request: Request, auth: ReturnType<typeof createAuth>): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const signedKeys = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const oauthQuery = new URLSearchParams([...params].filter(([key]) => signedKeys.has(key))).toString();
  const { secret } = await auth.$context;
  if (!oauthQuery || !(await verifyOAuthQueryParams(oauthQuery, secret))) {
    return new Response("Invalid or expired authorization request.", { status: 400 });
  }

  const verified = new URLSearchParams(oauthQuery);
  const clientId = verified.get("client_id");
  const redirectUri = verified.get("redirect_uri");
  if (!clientId || !redirectUri) return new Response("Incomplete authorization request.", { status: 400 });

  let clientName = "An application";
  try {
    const client = await auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: request.headers,
    });
    clientName = String(client.client_name ?? client.client_id ?? clientId);
  } catch {
    return new Response("The requesting application is unknown or disabled.", { status: 401 });
  }

  let destination = redirectUri;
  try { destination = new URL(redirectUri).host || redirectUri; } catch { /* show custom-scheme URI */ }
  const scopes = (verified.get("scope") ?? "").split(/\s+/).filter(Boolean);
  const list = scopes.map((scope) => `<li>${htmlEscape(scope)}</li>`).join("");
  const body = `
    <h1>Approve connection?</h1>
    <p><strong>${htmlEscape(clientName)}</strong> is requesting access to Stockroom Inventory.</p>
    <p>Authorization will return to: <strong>${htmlEscape(destination)}</strong></p>
    <p>Requested permissions:</p><ul>${list || "<li>Basic MCP access</li>"}</ul>
    <p><small>The app name is supplied by the client and is not a verified identity.</small></p>
    <button id="approve">Approve access</button><button class="secondary" id="deny">Deny</button><p id="error" role="alert"></p>`;
  const script = `
    async function decide(accept){
      try{
        const result=await window.stockroomAuth.consent(accept);
        if(result.error)throw new Error(result.error.message||"Consent failed");
        if(result.data&&result.data.url)location.assign(result.data.url);
      }catch(e){document.getElementById("error").textContent=e.message;}
    }
    document.getElementById("approve").addEventListener("click",()=>decide(true));
    document.getElementById("deny").addEventListener("click",()=>decide(false));
  `;
  return page("Approve connection · Stockroom", body, script, authFlowBundle);
}

export default {
  async fetch(request: Request, env: Env, _ctx: WorkerExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "stockroom-inventory-mcp",
        stage: "oauth-protected-mcp-foundation",
      });
    }

    const auth = createAuth(env, request.url);
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (url.pathname === "/sign-in" && request.method === "GET") return signInPage();
    if (url.pathname === "/sign-up" && request.method === "GET") return signUpPage();
    if (url.pathname === "/onboarding" && request.method === "GET") return onboardingPage();
    if (url.pathname === "/consent" && request.method === "GET") return consentPage(request, auth);

    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    }
    if (!env.MCP_RESOURCE) {
      return Response.json({ error: "MCP_RESOURCE_NOT_CONFIGURED" }, { status: 503 });
    }

    const mcpServerHandler = createMcpHandler(() => createServer(env), { legacy: "reject" });
    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        const authInfo = toAuthInfo(authenticatedRequest, claims as Record<string, unknown>);
        return mcpServerHandler.fetch(authenticatedRequest, { authInfo });
      },
      { resource: env.MCP_RESOURCE, requiredScopes: ["mcp:tools"] },
    );
    return protectedHandler(request);
  },
};
