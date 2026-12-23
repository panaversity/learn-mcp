import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = dirname(fileURLToPath(import.meta.url));
const migration0006 = readFileSync(join(testDir, "../db/migrations/0006_row_level_security.sql"), "utf8");
const migration0007 = readFileSync(join(testDir, "../db/migrations/0007_revoke_connector_default_table_privileges.sql"), "utf8");
const migration0007Sql = migration0007.replace(/--[^\n]*/g, " ");

describe("connector default table privileges", () => {
  it("documents the broad default grant introduced by migration 0006", () => {
    expect(migration0006).toMatch(/ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector/i);
  });

  it("revokes only those four default table privileges in the follow-up migration", () => {
    expect(migration0007Sql.trim()).toBe("ALTER DEFAULT PRIVILEGES IN SCHEMA public\n    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM stockroom_connector;");
    expect(migration0007Sql).not.toMatch(/\bGRANT\b/i);
    expect(migration0007Sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(migration0007).toMatch(/same owner\/migration role/i);
  });
});
