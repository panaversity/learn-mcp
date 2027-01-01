import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";

// A new auth instance for every request: the D1 binding only exists while a request is being served.
export function createAuth(env: Env) {
  return betterAuth({
    database: env.AUTH_DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    emailAndPassword: { enabled: true },
    // Session JWTs share the access tokens' signing key, so the JWT plugin's /token route stays off.
    disabledPaths: ["/token"],
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      // Companies (tenants), members and roles.
      organization(),
      // mcp() is the OAuth server. Do not add oauthProvider() as well.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${env.BETTER_AUTH_URL}/mcp`,
      }),
      // Claude and ChatGPT identify themselves with a Client ID Metadata Document.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;