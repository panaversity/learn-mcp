import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { scopeChallengeFor } from "../security/scopes.js";
import { AuthError, getCurrentMember, isAdminRole, type MemberRecord, type TenantContext } from "../tenant/tenant.js";

export const ListCompanyMembersInput = z.object({}).strict();

export const CompanyMemberSchema = z
  .object({
    id: z.string().min(1),
    organizationId: z.string().min(1),
    userId: z.string().min(1),
    role: z.string().min(1),
    createdAt: z.string(),
    name: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
  })
  .strict();

export const ListCompanyMembersOutput = z
  .object({
    members: z.array(CompanyMemberSchema),
    count: z.number().int().min(0),
  })
  .strict();

interface MemberWithUserRow {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  createdAt: string;
  name: string | null;
  email: string | null;
}

export async function listCompanyMembers(db: D1Database, ctx: TenantContext): Promise<MemberRecord[]> {
  // Admin check is repeated here against D1 immediately before reading membership.
  const current = await getCurrentMember(db, ctx);
  if (!isAdminRole(current.role)) {
    throw new AuthError(403, "FORBIDDEN", "Admin role required to list company members.");
  }

  const result = await db
    .prepare(
      `SELECT m.id, m.organizationId, m.userId, m.role, m.createdAt, u.name, u.email
       FROM member m
       JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ?
       ORDER BY m.createdAt ASC`,
    )
    .bind(ctx.orgId)
    .all<MemberWithUserRow>();

  return result.results.map((row) => ({
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    role: row.role,
    createdAt: row.createdAt,
    name: row.name,
    email: row.email,
  }));
}

export function registerListCompanyMembers(server: McpServer, db: D1Database, ctx: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Admin-only: list members of the caller's current company (organization) with roles. Does not accept organization or user IDs; tenant comes only from the verified token. No note data.",
      inputSchema: ListCompanyMembersInput,
      outputSchema: ListCompanyMembersOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, scopeChallenge: scopeChallengeFor("list_company_members"),
    },
    async () => {
      try {
        const members = await listCompanyMembers(db, ctx);
        return {
          content: [{ type: "text" as const, text: `Found ${members.length} company member(s).` }],
          structuredContent: { members, count: members.length },
        };
      } catch (error) {
        if (error instanceof AuthError) {
          return {
            content: [{ type: "text" as const, text: `${error.code}: ${error.message}` }],
            isError: true,
          };
        }
        return {
          content: [{ type: "text" as const, text: "AUTH_STORAGE_ERROR: Could not list company members. Retry later." }],
          isError: true,
        };
      }
    },
  );
}
