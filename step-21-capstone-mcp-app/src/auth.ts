import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { D1Dialect } from "kysely-d1";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
// Imported dynamically inside buildAuth(), not statically here - see the
// comment above getAuth() for why.

// Matches wrangler.jsonc's d1_databases binding and the MCP_BASE_URL var set
// there (or overridden with `wrangler secret put` style vars per environment).
declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      MCP_BASE_URL: string;
      BETTER_AUTH_SECRET: string;
    }
  }
}

// Security review finding: without an explicit `secret`, Better Auth signs
// session/OAuth-state cookies - and encrypts the JWKS private key it stores
// in D1 for signing MCP access tokens - with a hardcoded fallback
// ("better-auth-secret-12345678901234567890", baked into the package and
// the same for every Better Auth deployment on earth) whenever
// BETTER_AUTH_SECRET isn't set. Better Auth only refuses to start on that
// fallback when `NODE_ENV === "production"`, which Workers never sets, so
// this was silently in effect on the real deployed server. Set with
// `wrangler secret put BETTER_AUTH_SECRET` (generate one locally first,
// e.g. `openssl rand -base64 32` - never type a real secret into a chat).
// `npx auth generate`/`migrate` read auth.cli.ts instead, which never
// serves real traffic, so no placeholder-detection dance is needed here.
function getBetterAuthSecret(): string {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret || secret.startsWith("env.")) {
    throw new Error(
      "BETTER_AUTH_SECRET is not set. Run `wrangler secret put BETTER_AUTH_SECRET` " +
        "with a value from `openssl rand -base64 32` (or similar) before deploying.",
    );
  }
  return secret;
}

// The URL clients connect to. Tokens are bound to this exact resource
// (RFC 8707), so it must match the deployed /mcp URL precisely - no
// trailing slash, no query string. Exported so index.ts can pass the same
// value to requireMcpAuth's `resource` option - its own default is just
// the base URL, not `${baseURL}/mcp`, which would otherwise reject every
// real access token mcp() issues as a different (wrong) audience.
// `npx auth generate`/`migrate` load this file through a stub `env` whose
// every property access returns a literal "env.<NAME>" placeholder string
// (confirmed by testing - not documented), so it can't give us a real
// MCP_BASE_URL to build a resource URL from. Detect that exact placeholder
// and fall back to a dummy absolute URL: the CLI only reads the schema
// these plugins declare, never serves real traffic with it.
export function getMcpBaseUrl(): string {
  const rawMcpBaseUrl = env.MCP_BASE_URL;
  return typeof rawMcpBaseUrl === "string" && !rawMcpBaseUrl.startsWith("env.")
    ? rawMcpBaseUrl
    : "https://placeholder.invalid";
}

export function getMcpResource(): string {
  return `${getMcpBaseUrl()}/mcp`;
}

async function buildAuth() {
  const MCP_BASE_URL = getMcpBaseUrl();
  const MCP_RESOURCE = getMcpResource();

  // @better-auth/sso pulls in samlify, tldts and @xmldom/xmldom, which do
  // real synchronous work (large embedded datasets, XML/crypto library
  // init) when their module graph first evaluates. A static top-level
  // import pays that cost during the Worker's own module-evaluation phase
  // - counted toward Cloudflare's startup CPU-time limit - even though
  // sso() itself is never called until a request actually builds this
  // auth instance. A dynamic import here defers that cost to first use,
  // inside a request's execution context, same reasoning as this
  // function's own lazy construction below.
  const { sso } = await import("@better-auth/sso");

  // A Client ID Metadata Document is just the client's own metadata, served
  // by the client itself at an HTTPS URL that doubles as its client_id. cimd()
  // wants the same signature as the global `fetch` and does its own parsing
  // and spec validation on the Response - we don't need to do either. Wrapped
  // in an arrow function, not passed as the bare `fetch` reference, so cimd()
  // invoking it as its own callback can't change how `fetch` gets called.
  const fetchClientMetadataResource = (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, init);

  const auth = betterAuth({
    // Without this, Better Auth tries to derive the base URL from the
    // incoming request, which doesn't exist yet during `auth generate` and
    // isn't reliable enough for OAuth callbacks/redirects anyway.
    baseURL: MCP_BASE_URL,
    // Signs session/OAuth-state cookies and encrypts the JWKS private key
    // at rest in D1. See getBetterAuthSecret()'s comment above - without
    // this, Better Auth silently falls back to a fixed, publicly known
    // default on Workers.
    secret: getBetterAuthSecret(),
    // Better Auth's own data (users, sessions, OAuth clients) lives in D1 -
    // never in the same KV namespace as the notes. See wrangler.jsonc's
    // d1_databases entry. Wrapped in a Kysely dialect (rather than passed as
    // a raw D1Database) because `auth generate`/`migrate` only produce SQL
    // migration files for a Kysely-backed database - confirmed by testing,
    // not documented.
    database: { dialect: new D1Dialect({ database: env.DB }), type: "sqlite" },
    // Email + password stays available alongside SSO (the sso() plugin,
    // below) - a company without its own identity provider yet still
    // needs a way to sign in.
    emailAndPassword: {
      enabled: true,
    },
    plugins: [
      // Required infrastructure for mcp()/oauth-provider's JWKS - signs the
      // OAuth access tokens mcp() issues. `definePayload` only shapes the
      // separate /token and id_token endpoints, not the OAuth access token
      // itself (confirmed by testing: an access token minted through the
      // real authorize -> token flow has no custom claims at all, just the
      // standard sub/aud/client_id/scope/iss/exp set) - so the company is
      // looked up from the verified `sub` in index.ts instead, not carried
      // as a token claim.
      jwt(),
      // Every user belongs to a company (tenant) with a role. A personal
      // company is created on first sign-in - see the user.create.after
      // hook below. creatorRole: "admin" keeps this step's two roles (member,
      // admin) exactly as planned, instead of Better Auth's default "owner"
      // for whoever creates a company.
      organization({ creatorRole: "admin" }),
      // The actual OAuth 2.1 / OIDC authorization server, configured for
      // MCP: binds tokens to MCP_RESOURCE, serves RFC 9728 protected-resource
      // metadata, and protects /mcp via requireMcpAuth (see index.ts).
      mcp({
        resource: MCP_RESOURCE,
        loginPage: "/login",
        consentPage: "/consent",
      }),
      // Client ID Metadata Documents: the MCP 2026-07-28-preferred way for a
      // client (Claude, ChatGPT) to register, instead of Dynamic Client
      // Registration. mcp() only turns on client registration when something
      // actually implements it - this is that something.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
      // Lets a company sign in through its own identity provider
      // (OIDC or SAML) instead of email+password, the Core "sign-in,
      // many companies" row this step's own requirements table asks
      // for. Registering the plugin needs no provider config up
      // front - a real client's own OIDC/SAML details get registered
      // per company later, through this plugin's own admin API
      // (`auth.api.createSSOProvider`), once a real identity provider
      // exists to register. Not configured against a real provider in
      // this sandbox - see NOTES.md and SECURITY.md for what that
      // would take.
      sso(),
    ],
    databaseHooks: {
      user: {
        create: {
          // Runs once, right after a brand-new user row is created. Gives
          // every user a company to belong to from their very first sign-in,
          // so no tool ever has to handle "user with no organization yet".
          async after(user) {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `user-${user.id}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },
  });

  return auth;
}

let cachedAuth: ReturnType<typeof buildAuth> | undefined;

// Building the Better Auth instance at module scope crashes under workerd:
// `new ZodLazy(...)` (deep inside zod's own code, triggered by this plugin
// stack) throws "ZodLazy is not a constructor" specifically during the
// Worker's global-scope module evaluation. The exact same plugins build
// fine when constructed inside a request's execution context instead -
// confirmed with a minimal reproduction that isolated just this plugin
// stack. So this is built lazily, on first use inside an actual request,
// and cached per isolate (not per request - nothing here holds
// request-specific state, same as the McpServer factory in index.ts holds
// no module-scope request state despite being built once at import time).
// Returns a Promise (not the auth instance directly) because buildAuth()
// itself is now async - see its own comment on the dynamic sso() import.
// The promise itself is cached, not just its resolved value, so concurrent
// first-requests await the same in-flight build instead of racing to build
// two auth instances.
export function getAuth() {
  if (!cachedAuth) cachedAuth = buildAuth();
  return cachedAuth;
}
