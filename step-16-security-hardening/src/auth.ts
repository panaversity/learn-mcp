import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { jwt } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { env } from "cloudflare:workers";
import { fetchCimdResource, isAllowedCimdDocumentUrl } from "./cimd-transport";
import { SALES_READ, SALES_WRITE } from "./scopes";

// The defaults let Better Auth's schema CLI load the plugin definitions in
// Node. The Worker rejects requests until the learner supplies real values.
const configuredBaseURL = env.BETTER_AUTH_URL;
const baseURL = (() => {
  try {
    return new URL(configuredBaseURL || "http://localhost:5173").origin;
  } catch {
    return "http://localhost:5173";
  }
})();
const secret = env.BETTER_AUTH_SECRET || "schema-generation-only-secret-never-use-at-runtime";
const resource = new URL("/mcp", baseURL).href;

export const auth = betterAuth({
  appName: "Stockroom Notes",
  baseURL,
  secret,
  database: env.AUTH_DB,
  emailAndPassword: {
    enabled: true
  },
  disabledPaths: ["/token"],
  advanced: {
    ipAddress: {
      ipAddressHeaders: ["cf-connecting-ip"]
    }
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user: { id: string; name: string }) => {
          const slug = `personal-${user.id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
          await auth.api.createOrganization({
            body: {
              name: `${user.name}'s company`,
              slug,
              userId: user.id
            }
          });
        }
      }
    }
  },
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    organization({
      creatorRole: "admin",
      defaultRole: "member",
      requireEmailVerificationOnInvitation: true
    }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource,
      scopes: ["openid", "profile", "email", "offline_access", SALES_READ, SALES_WRITE],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access", SALES_READ, SALES_WRITE],
      clientRegistrationDefaultApplicationType: "infer",
      extensions: [{
        claims: {
          accessToken: async ({ user, sessionId, ctx }) => {
            if (!user || !sessionId) return {};
            const session = await ctx.context.adapter.findOne({
              model: "session",
              where: [{ field: "id", value: sessionId }]
            }) as { userId?: unknown; activeOrganizationId?: unknown } | null;
            const orgId = session?.activeOrganizationId;
            if (session?.userId !== user.id || typeof orgId !== "string") return {};
            const membership = await ctx.context.adapter.findOne({
              model: "member",
              where: [
                { field: "organizationId", value: orgId },
                { field: "userId", value: user.id }
              ]
            });
            return membership ? { orgId } : {};
          }
        }
      }]
    }),
    cimd({
      fetchClientMetadataResource: fetchCimdResource,
      metadataProfile: "mcp-2026-07-28",
      isMetadataDocumentUrlAllowed: (clientId) => isAllowedCimdDocumentUrl(clientId)
    })
  ]
});

export { resource };
export const authConfigured = Boolean(env.BETTER_AUTH_URL && env.BETTER_AUTH_SECRET);
