import type { Auth } from "./auth";

/**
 * Who is calling, resolved from the verified token.
 *
 * The token proves the user id. The company and the role are read from the
 * membership table on every request, because a user can be removed or demoted
 * while a token is still valid. No tool ever takes a user or company id as an
 * argument.
 */
export type Identity = {
  userId: string;
  userName: string;
  orgId: string;
  orgName: string;
  /** "admin" or "member" (the organization plugin allows custom roles later). */
  role: string;
};

export class IdentityError extends Error {}

type UserRow = { id: string; name: string; email: string };
type MemberRow = { organizationId: string; role: string };
type OrganizationRow = { id: string; name: string };

export async function resolveIdentity(
  auth: Auth,
  claims: Record<string, unknown>,
): Promise<Identity> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  if (!userId) {
    throw new IdentityError("The access token has no subject, so there is no user to act for.");
  }

  const ctx = await auth.$context;
  const user = (await ctx.adapter.findOne({
    model: "user",
    where: [{ field: "id", value: userId }],
  })) as UserRow | null;

  if (!user) {
    throw new IdentityError(
      "This token belongs to a user that no longer exists. Remove the connector and sign in again.",
    );
  }

  const members = (await ctx.adapter.findMany({
    model: "member",
    where: [{ field: "userId", value: userId }],
  })) as MemberRow[];

  if (members.length === 0) {
    throw new IdentityError(
      "You are signed in but not a member of any company yet. Open the connector again so the sign-in can create your company.",
    );
  }

  // One membership is the normal case. A user in several companies gets the
  // first one until step 7 adds the company switch.
  const member = [...members].sort((a, b) => a.organizationId.localeCompare(b.organizationId))[0]!;
  const organization = (await ctx.adapter.findOne({
    model: "organization",
    where: [{ field: "id", value: member.organizationId }],
  })) as OrganizationRow | null;

  return {
    userId: user.id,
    userName: user.name,
    orgId: member.organizationId,
    orgName: organization?.name ?? "your company",
    role: member.role,
  };
}

/**
 * Company admins, plus the owner: Better Auth makes whoever creates a company
 * its "owner", and an owner can do everything an admin can.
 */
export const isAdmin = (identity: Identity): boolean =>
  identity.role === "admin" || identity.role === "owner";
