import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { provisionCompanyForOrganization } from "./db";

export interface AuthEnv {
  AUTH_DB?: unknown;
  ONBOARDING_DATABASE_URL?: string;
  BETTER_AUTH_SECRET?: string;
  BASE_URL?: string;
  MCP_RESOURCE?: string;
}

/** Create Better Auth inside the request scope so D1 comes from this Worker invocation. */
export function createAuth(env: AuthEnv, requestUrl: string) {
  if (!env.AUTH_DB) {
    throw new Error("AUTH_DB_NOT_CONFIGURED: create the Cloudflare D1 binding");
  }
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
    throw new Error("BETTER_AUTH_SECRET_NOT_CONFIGURED: set a 32+ character Worker secret");
  }

  const baseURL = env.BASE_URL ?? new URL(requestUrl).origin;
  const resource = env.MCP_RESOURCE;
  if (!resource) {
    throw new Error("MCP_RESOURCE_NOT_CONFIGURED: set the canonical HTTPS /mcp resource URL");
  }

  return betterAuth({
    database: env.AUTH_DB as never,
    baseURL,
    trustedOrigins: [baseURL],
    secret: env.BETTER_AUTH_SECRET,
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    plugins: [
      organization({
        organizationHooks: {
          afterCreateOrganization: async ({ organization }) => {
            await provisionCompanyForOrganization(env, organization.id, organization.name);
          },
        },
      }),
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        signup: { page: "/sign-up" },
        resource,
        scopes: ["openid", "profile", "mcp:tools"],
        refreshTokenReuseInterval: 0,
      }),
    ],
  });
}
