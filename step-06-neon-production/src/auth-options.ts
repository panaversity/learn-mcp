import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";

/**
 * Step 04: who is calling.
 *
 * One function builds the Better Auth options, so the Worker and the schema
 * generator (scripts/auth.config.ts) can never drift apart. The Worker passes
 * its D1 binding; the generator leaves the database out and only needs the
 * models that the plugins add.
 */
export type AuthSettings = {
  /** Public origin of this Worker, for example https://learn-mcp-step-04.example.workers.dev */
  baseURL: string;
  /** Signing secret for cookies and tokens. Comes from a Worker secret, never from the repo. */
  secret: string;
  /** D1 binding. Omitted only when generating the schema with the Better Auth CLI. */
  database?: D1Database;
};

export function createAuthOptions({ baseURL, secret, database }: AuthSettings) {
  // The MCP access tokens are audience-bound to this exact URL, so it has to
  // match the URL the clients connect to.
  const resource = `${baseURL.replace(/\/$/, "")}/mcp`;

  const options = {
    appName: "Stockroom sales assistant",
    baseURL,
    basePath: "/api/auth",
    secret,
    // Cookies and redirects only come from our own origin.
    trustedOrigins: [baseURL.replace(/\/$/, "")],
    emailAndPassword: {
      enabled: true,
      // This is a bootcamp server, not a product: no mail is sent, so the
      // first sign-in is also the sign-up.
      requireEmailVerification: false,
      minPasswordLength: 8,
    },
    // The JWT plugin can mint a session JWT on its own /token route. A session
    // JWT and an access token share a signing key, so a resource server that
    // checks only issuer and audience could accept the wrong one. Removing the
    // route makes that impossible.
    disabledPaths: ["/token"],
    plugins: [
      // Required by the MCP plugin: it provides the stable signing key and the
      // /jwks endpoint that requireMcpAuth verifies tokens against.
      jwt({ disableSettingJwtHeader: true }),
      // Companies (tenants), members and roles.
      organization(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource,
        scopes: ["openid", "profile", "email", "offline_access"],
        // Client ID Metadata Documents need a fetch transport that resolves DNS
        // once and pins the address, which a Worker cannot provide. Dynamic
        // client registration is still allowed by the 2026-07-28 spec, so we
        // use it and say so in NOTES.md.
        allowDynamicClientRegistration: true,
        // MCP clients register themselves before signing in, so there is no
        // Better Auth session to authorise the registration itself.
        allowUnauthenticatedClientRegistration: true,
        // One extra page after sign-in and before consent: it makes sure the
        // user belongs to a company, because every note is stored per company.
        postLogin: {
          page: "/welcome",
          shouldRedirect: ({ isContinuation }) => !isContinuation,
          consentReferenceId: ({ session }) =>
            (session as { activeOrganizationId?: string | null }).activeOrganizationId ?? undefined,
        },
      }),
    ],
  } satisfies BetterAuthOptions;

  return database ? { ...options, database } : options;
}
