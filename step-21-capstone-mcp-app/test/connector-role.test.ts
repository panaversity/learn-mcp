import { describe, expect, it } from "vitest";
import roleMigrationSql from "../db/migrations/0002_connector_role.sql?raw";

describe("connector role migration", () => {
  it("defines stockroom_connector with NOBYPASSRLS and least privilege", () => {
    const sqlWithoutComments = roleMigrationSql.replace(/--.*$/gm, "");
    expect(sqlWithoutComments).toContain("CREATE ROLE stockroom_connector");
    expect(sqlWithoutComments).toContain("NOBYPASSRLS");
    expect(sqlWithoutComments).toContain("NOSUPERUSER");
    expect(sqlWithoutComments).toContain("NOCREATEDB");
    expect(sqlWithoutComments).toContain("NOCREATEROLE");
    expect(sqlWithoutComments).toContain("NOREPLICATION");
    expect(sqlWithoutComments).toMatch(/REVOKE CREATE ON SCHEMA/i);
    expect(sqlWithoutComments).toMatch(/REVOKE TRUNCATE ON TABLE/i);
    expect(sqlWithoutComments).not.toMatch(/\bBYPASSRLS\b/);
  });
});
