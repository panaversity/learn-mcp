import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import authMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";
import { resolveTenantDatabase } from "../src/tenant-db";

const sharedOrg = "tenant-db-shared";
const dedicatedOrg = "tenant-db-dedicated";
const invalidOrg = "tenant-db-invalid";

beforeAll(async () => {
  for (const table of ["tenants", "organization"]) {
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  }
  for (const sql of [authMigration, fixAuthMigration, tenantsMigration]) {
  for (const statement of sql
    .split("--> statement-breakpoint")
    .map((part) => part.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
  }
  const now = Date.now();
  for (const orgId of [sharedOrg, dedicatedOrg, invalidOrg]) {
    await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
      .bind(orgId, orgId, orgId, now)
      .run();
  }
  await env.AUTH_DB.prepare("INSERT INTO tenants (org_id,tier,database_binding,created_at) VALUES (?,?,?,?)")
    .bind(sharedOrg, "shared", "HYPERDRIVE", now)
    .run();
  await env.AUTH_DB.prepare("INSERT INTO tenants (org_id,tier,database_binding,created_at) VALUES (?,?,?,?)")
    .bind(dedicatedOrg, "dedicated", "HYPERDRIVE_ENTERPRISE", now)
    .run();
  await env.AUTH_DB.prepare("INSERT INTO tenants (org_id,tier,database_binding,created_at) VALUES (?,?,?,?)")
    .bind(invalidOrg, "shared", "HYPERDRIVE_ENTERPRISE", now)
    .run();
});

describe("tenant database router", () => {
  it("routes a missing tenant row to the shared database", async () => {
    const database = await resolveTenantDatabase(env, { orgId: "tenant-db-default" });
    expect(database?.connectionString).toBe(env.HYPERDRIVE?.connectionString);
  });

  it("routes a shared tenant to the shared database", async () => {
    const database = await resolveTenantDatabase(env, { orgId: sharedOrg });
    expect(database?.connectionString).toBe(env.HYPERDRIVE?.connectionString);
    expect(database?.connectionString).not.toBe(env.HYPERDRIVE_ENTERPRISE?.connectionString);
  });

  it("routes an enterprise tenant to its dedicated database", async () => {
    const database = await resolveTenantDatabase(env, { orgId: dedicatedOrg });
    expect(database?.connectionString).toBe(env.HYPERDRIVE_ENTERPRISE?.connectionString);
    expect(database?.connectionString).not.toBe(env.HYPERDRIVE?.connectionString);
  });

  it("refuses a binding that does not match the tenant tier", async () => {
    expect(await resolveTenantDatabase(env, { orgId: invalidOrg })).toBeNull();
  });
});
