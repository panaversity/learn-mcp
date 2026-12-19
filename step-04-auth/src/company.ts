export type Company = { orgId: string; role: string };

export function isAdminRole(role: string): boolean {
  return role === "admin" || role === "owner";
}

// Finds the user's company (their first membership). A user with no company gets a personal one,
// with the admin role, the first time they use the server.
export async function findOrCreateCompany(db: D1Database, userId: string): Promise<Company> {
  const existing = await db
    .prepare("SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1")
    .bind(userId)
    .first<{ organizationId: string; role: string }>();
  if (existing) return { orgId: existing.organizationId, role: existing.role };

  const user = await db
    .prepare("SELECT name, email FROM user WHERE id = ?")
    .bind(userId)
    .first<{ name: string | null; email: string | null }>();
  if (!user) throw new Error("Signed-in user was not found.");

  const orgId = crypto.randomUUID();
  const now = new Date().toISOString();
  const label = user.name || user.email || "My";
  await db.batch([
    db
      .prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(orgId, `${label} (personal)`, `personal-${userId.toLowerCase()}`, now),
    db
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), orgId, userId, "admin", now),
  ]);
  return { orgId, role: "admin" };
}

export type CompanyMember = { userId: string; role: string; email: string; name: string };

export async function listCompanyMembers(db: D1Database, orgId: string): Promise<CompanyMember[]> {
  const result = await db
    .prepare(
      "SELECT m.userId AS userId, m.role AS role, u.email AS email, u.name AS name " +
        "FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY m.createdAt ASC",
    )
    .bind(orgId)
    .all<CompanyMember>();
  return result.results;
}