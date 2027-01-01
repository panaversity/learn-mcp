
import { betterAuth } from "better-auth";
import { mcp } from "@better-auth/mcp";
import { extendOAuthProvider } from "@better-auth/oauth-provider";
import { jwt, organization } from "better-auth/plugins";
import { getOrgAdapter } from "better-auth/plugins/organization";

const BASE_URL = "https://learn-mcp-step-04.umerfakih.workers.dev";

export function createAuth(env: Env & { BETTER_AUTH_SECRET: string }) {
    const secret = env.BETTER_AUTH_SECRET;

    if (!secret) {
        throw new Error("BETTER_AUTH_SECRET is not configured.");
    }

    return betterAuth({
        appName: "Learn MCP Step 04",
        baseURL: BASE_URL,
        trustedOrigins: [
            BASE_URL,
            "http://localhost",
            "http://127.0.0.1",
        ],
        secret,
        database: env.DB,

        emailAndPassword: {
            enabled: true,
        },

        databaseHooks: {
            user: {
                create: {
                    after: async (user, context) => {
                        if (!context) {
                            throw new Error("User creation context is missing.");
                        }

                        const orgAdapter = getOrgAdapter(context.context);
                        const safeUserId = user.id.toLowerCase().replace(/[^a-z0-9-]/g, "-");

                        const personalOrganization = await orgAdapter.createOrganization({
                            organization: {
                                name: `${user.name}'s Personal Company`,
                                slug: `personal-${safeUserId}`,
                                createdAt: new Date(),
                            },
                        });

                        await orgAdapter.createMember({
                            organizationId: personalOrganization.id,
                            userId: user.id,
                            role: "owner",
                        });

                        await context.context.adapter.update({
                            model: "session",
                            where: [{ field: "userId", value: user.id }],
                            update: {
                                activeOrganizationId: personalOrganization.id,
                            },
                        });
                    },
                },
            },
        },

        plugins: [
            jwt(),
            organization({
                allowUserToCreateOrganization: true,
                creatorRole: "owner",
            }),
            mcp({
                loginPage: "/login",
                consentPage: "/consent",
                resource: `${BASE_URL}/mcp`,
                allowDynamicClientRegistration: true,
                allowUnauthenticatedClientRegistration: true,
            }),
            {
                id: "organization-access-token-claims",
                init(ctx) {
                    extendOAuthProvider(ctx, {
                        claims: {
                            accessToken: async ({ ctx, user, sessionId }) => {
                                if (!user?.id || !sessionId) return {};

                                const session = await ctx.context.adapter.findOne({
                                    model: "session",
                                    where: [{ field: "id", value: sessionId }],
                                }) as { activeOrganizationId?: string } | null;

                                const organizationId = session?.activeOrganizationId;
                                if (typeof organizationId !== "string" || !organizationId) {
                                    return {};
                                }

                                const member = await ctx.context.adapter.findOne({
                                    model: "member",
                                    where: [
                                        { field: "organizationId", value: organizationId },
                                        { field: "userId", value: user.id },
                                    ],
                                }) as { role: string } | null;

                                if (!member) return {};

                                return {
                                    organization_id: organizationId,
                                    organization_role: member.role,
                                };
                            },
                        },
                    });
                },
            },
        ],
    });
}
