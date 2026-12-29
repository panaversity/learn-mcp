import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import authMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";
import { resolveTenantDatabase } from "../src/tenant-db";

const org = "tenant-db-shared";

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
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(org, org, org, now)
    .run();
  await env.AUTH_DB.prepare("INSERT INTO tenants (org_id,tier,database_binding,created_at) VALUES (?,?,?,?)")
    .bind(org, "shared", "HYPERDRIVE", now)
    .run();
});

describe("tenant database router", () => {
  it("routes every tenant to the one shared Hyperdrive connection", async () => {
    const known = await resolveTenantDatabase(env, { orgId: org });
    const missing = await resolveTenantDatabase(env, { orgId: "tenant-db-default" });
    expect(known?.connectionString).toBe(env.HYPERDRIVE?.connectionString);
    expect(missing?.connectionString).toBe(env.HYPERDRIVE?.connectionString);
  });
});
