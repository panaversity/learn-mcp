import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { allowedClientMetadataUrl, fetchAllowedClientMetadata } from "./client-allowlist.js";
import { captureVerificationEmail } from "./email.js";

export interface Membership { organizationId: string; role: string; }
export const ORG_CLAIM = "org_id";
export const PAGES = { signIn: "/sign-in", selectCompany: "/select-company", consent: "/consent" } as const;

export interface AuthSettings {
  baseURL: string;
  membershipsOf: (userId: string) => Promise<Membership[]>;
}

export function authOptions({ baseURL, membershipsOf }: AuthSettings): BetterAuthOptions {
  const origin = new URL(baseURL).origin;
  return {
    appName: "learn-mcp-step-07",
    baseURL,
    trustedOrigins: [origin],
    disabledPaths: ["/token"],
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100, customRules: { "/sign-in/email": { window: 60, max: 5 }, "/sign-up/email": { window: 60, max: 5 } } },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    emailAndPassword: { enabled: true, requireEmailVerification: true, minPasswordLength: 12 },
    // Step 07 email verification. We send NO email and configure NO production provider; `captureVerificationEmail`
    // captures the verification message for development/testing (see src/auth/email.ts). `sendVerificationEmail`
    // builds `${baseURL}/verify-email?token=...&callbackURL=...`. UNVERIFIED users cannot accept invitations
    // (organization.requireEmailVerificationOnInvitation) or access protected company functionality (see caller.ts).
    // A production deployment MUST replace `captureVerificationEmail` with a real provider adapter + secrets.
    emailVerification: {
      sendVerificationEmail: captureVerificationEmail,
      expiresIn: 60 * 60, // verification link valid for 1 hour
      autoSignInAfterVerification: false,
      sendOnSignUp: false,
    },
    databaseHooks: {
      user: { create: { after: async (user, ctx) => {
        if (!ctx) return;
        const now = new Date();
        const org = await ctx.context.adapter.create<{ id: string }>({ model: "organization", data: { name: `${user.name || user.email}'s company`, slug: `personal-${user.id.toLowerCase()}`, createdAt: now } });
        await ctx.context.adapter.create({ model: "member", data: { organizationId: org.id, userId: user.id, role: "admin", createdAt: now } });
      } } },
      session: { create: { before: async (session) => {
        const [first] = await membershipsOf(session.userId);
        return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } };
      } } },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      // Step 07: verified-email invitee acceptance on a signed-in browser page; see src/auth/invitations.ts.
      organization({ creatorRole: "admin", allowUserToCreateOrganization: true, requireEmailVerificationOnInvitation: true }),
      mcp({
        resource: `${baseURL}/mcp`,
        loginPage: PAGES.signIn,
        consentPage: PAGES.consent,
        postLogin: {
          page: PAGES.selectCompany,
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const memberships = await membershipsOf(user.id);
            if (memberships.length <= 1) return false;
            if (!isContinuation) return true;
            const chosen = session.activeOrganizationId as string | null | undefined;
            return !memberships.some((m) => m.organizationId === chosen);
          },
          consentReferenceId: async ({ user, session }) => {
            const memberships = await membershipsOf(user.id);
            const chosen = session.activeOrganizationId as string | null | undefined;
            const match = memberships.find((m) => m.organizationId === chosen) ?? memberships[0];
            if (!match) throw new Error("This account does not belong to any company.");
            return match.organizationId;
          },
        },
        customAccessTokenClaims: ({ referenceId }) => ({ [ORG_CLAIM]: referenceId }),
        scopes: ["openid", "profile", "email", "offline_access"],
        grantTypes: ["authorization_code", "refresh_token"],
        accessTokenExpiresIn: 60 * 60,
      }),
      cimd({ metadataProfile: "mcp-2026-07-28", isMetadataDocumentUrlAllowed: allowedClientMetadataUrl, fetchClientMetadataResource: fetchAllowedClientMetadata }),
    ],
  } satisfies BetterAuthOptions;
}

