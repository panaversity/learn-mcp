import { env } from "cloudflare:workers";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./client-metadata-fetch";
import { STOCKROOM_SCOPES } from "./scopes";

/**
 * Better Auth is this server's OAuth authorization server: it signs people in,
 * asks for consent, and issues the access tokens Claude and ChatGPT send to /mcp.
 * All of its data (users, sessions, companies, OAuth clients and tokens) lives
 * in D1. Nothing about a user is kept in the Worker's memory.
 *
 * If you add or remove a plugin here, do the same in better-auth.schema.ts and
 * regenerate the migration (npm run auth:generate).
 */

// The public origin of this Worker, e.g. https://learn-mcp-step-17.<you>.workers.dev
// (http://localhost:8787 under `wrangler dev`, from .dev.vars).
const ORIGIN = env.BETTER_AUTH_URL;
// The MCP endpoint is the "protected resource". Every token is issued for exactly this URL.
export const MCP_RESOURCE = `${ORIGIN}/mcp`;
// Where Better Auth's own endpoints live. The issuer (the `iss` in every token) is ORIGIN + BASE_PATH.
export const AUTH_BASE_PATH = "/api/auth";
export const AUTH_ISSUER = `${ORIGIN}${AUTH_BASE_PATH}`;
// Step 16: what tools see in authInfo.token instead of the user's access token
// (src/index.ts), so no code path can pass the real token on to another service.
export const TOKEN_WITHHELD = "[withheld: tokens are never passed on]";

// Pages served by this Worker (see pages.ts). Better Auth sends the browser to them during sign-in.
export const SIGN_IN_PAGE = "/sign-in";
export const SELECT_COMPANY_PAGE = "/select-company";
export const CONSENT_PAGE = "/consent";

// The two roles this server knows about. The creator of a company is its admin.
export const ROLES = ["admin", "member"] as const;

/**
 * The Better Auth instance, built on the first request rather than when the
 * Worker loads: building it starts database work (seeding the /mcp resource
 * row), and Workers forbid I/O outside a request. The instance holds only
 * configuration, never anything about a user, so reusing it is safe.
 */
let instance: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

function createAuth() {
  return betterAuth({
    appName: "Stockroom sales",
    baseURL: ORIGIN,
    basePath: AUTH_BASE_PATH,
    // Signs session cookies and the signed OAuth query. A secret: .dev.vars locally, `wrangler secret put` in production.
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth recognises a D1 binding and talks to it directly (D1 has no transactions, which it handles).
    database: env.DB,

    // Our chosen sign-in method: email and password. Passwords are hashed with scrypt before they are stored.
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // The MCP plugin serves tokens at /oauth2/token, so the JWT plugin's own /token endpoint is switched off.
    disabledPaths: ["/token"],

    // Cloudflare puts the caller's real IP in this header. Rate limits and session records use it.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // Slow down password guessing. Counters are stored in D1, because a Worker's
    // memory is not shared between copies of the Worker and can vanish at any time.
    // Step 16 (SECURITY.md R8): on top of this 100 per minute per IP, Better Auth's
    // built-in special rule allows only 3 sign-in, sign-up, change-password or
    // change-email attempts per 10 seconds per IP (test/security/secrets-and-audit.test.ts).
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100 },

    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company where they are the admin,
          // so every user always belongs to at least one company (tenant).
          after: async (user) => {
            await getAuth().api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys at /api/auth/jwks,
      // so /mcp can check a token without a database lookup.
      // disableSettingJwtHeader: don't hand a JWT to ordinary browser sessions; only OAuth clients get tokens.
      jwt({ disableSettingJwtHeader: true }),

      // Turns Better Auth into an OAuth 2.1 authorization server set up for MCP.
      mcp({
        // RFC 8707: every token's audience is our /mcp URL, so a token minted for
        // another server is refused here, and ours is useless anywhere else.
        resource: MCP_RESOURCE,
        loginPage: SIGN_IN_PAGE,
        consentPage: CONSENT_PAGE,

        // After sign-in and before consent, the user picks which company this
        // connection is for. That choice is stored with the consent and the
        // tokens as their `referenceId`.
        postLogin: {
          page: SELECT_COMPANY_PAGE,
          // Always show the picker, and only move on once a company the user really belongs to is chosen.
          shouldRedirect: async ({ user, session, isContinuation }) => {
            if (!isContinuation) return true;
            const orgId = activeOrganizationOf(session);
            return !(orgId && (await isMember(orgId, user.id)));
          },
          consentReferenceId: async ({ user, session }) => {
            const orgId = activeOrganizationOf(session);
            if (!orgId || !(await isMember(orgId, user.id))) {
              throw new APIError("FORBIDDEN", { message: "Choose one of your companies before connecting." });
            }
            return orgId;
          },
        },

        // Put the chosen company into the access token as `org_id`. /mcp reads it
        // from the verified token (prompt 5), never from a tool argument. The role
        // is NOT put in the token: it is looked up on every request, so a demotion
        // or removal takes effect on the next call instead of when the token expires.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),

        // Dynamic Client Registration (DCR): the fallback the spec still allows for
        // apps that don't use Client ID Metadata Documents. MCP clients are public
        // apps with no account here, so registration must be open (unauthenticated).
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,

        // Access tokens last 1 hour (the default); apps renew them with a refresh
        // token (the `offline_access` scope), which lasts 30 days.
        accessTokenExpiresIn: 60 * 60,

        // Step 16: the scopes an app may ask for. The four standard ones, plus
        // ours (src/auth/scopes.ts). Better Auth publishes ours as
        // `scopes_supported` in /.well-known/oauth-protected-resource; the
        // standard ones belong to the authorization server and stay out of it.
        scopes: ["openid", "profile", "email", "offline_access", ...STOCKROOM_SCOPES],
      }),

      // Client ID Metadata Documents (CIMD), the registration method the
      // 2026-07-28 spec prefers: the app's client_id is an HTTPS URL describing it.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
        // Step 16: re-read the app's metadata document on every sign-in, never
        // from a cache. Why: Claude's and ChatGPT's client records live in the
        // sign-in database every step shares, and each time a step re-reads the
        // document it stores the scopes THAT step allows. Older steps would put
        // back a list without stockroom:*, and this step's sign-in would then
        // fail with invalid_scope. Re-reading first writes our list back just
        // before Better Auth checks it. (Older steps keep working: our list
        // contains theirs.) The cost is one small HTTPS fetch per sign-in step.
        metadataRevalidationInterval: 0,
        // So we can see in the logs which apps use CIMD.
        onClientCreated: ({ client }) => {
          console.log(JSON.stringify({ event: "oauth_client_registered", via: "cimd", clientId: client.clientId }));
        },
      }),

      // Companies (tenants), members and roles. A user can belong to several companies.
      organization({
        // The person who creates a company becomes its admin (instead of Better Auth's default "owner").
        creatorRole: "admin",
        // Sign-up doesn't verify email addresses yet, so anyone could create an
        // account as bob@client.com and accept an invitation meant for Bob, which
        // would put them inside Bob's company. Only a verified email may accept.
        requireEmailVerificationOnInvitation: true,
      }),
    ],
  });
}

/** The company chosen on the picker page, stored on the browser session. */
function activeOrganizationOf(session: Record<string, unknown>): string | undefined {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Checked against the database every time, never trusted from the browser. */
async function isMember(orgId: string, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(`select 1 from "member" where "organizationId" = ? and "userId" = ?`)
    .bind(orgId, userId)
    .first();
  return row !== null;
}
