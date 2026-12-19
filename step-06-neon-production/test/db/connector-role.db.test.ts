import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withPostgresClient } from "../../src/postgres";

type RoleRow = {
  rolname: string;
  rolbypassrls: boolean;
  rolsuper: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
};

describe("Neon connector role (live DB)", () => {
  it("has rolbypassrls = false and no schema-owner or superuser flags", async () => {
    const connectionString = env.HYPERDRIVE?.connectionString;
    expect(connectionString, "Configure CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars").toBeTruthy();

    const role = await withPostgresClient(connectionString, async (client) => {
      const result = await client.query<RoleRow>(
        `SELECT rolname, rolbypassrls, rolsuper, rolcreatedb, rolcreaterole
         FROM pg_roles
         WHERE rolname = 'stockroom_connector'`
      );
      return result.rows[0];
    });

    expect(role, "Role stockroom_connector must exist — run npm run db:migrate first").toBeDefined();
    expect(role!.rolbypassrls).toBe(false);
    expect(role!.rolsuper).toBe(false);
    expect(role!.rolcreatedb).toBe(false);
    expect(role!.rolcreaterole).toBe(false);
  });

  it("connects as stockroom_connector and cannot create tables", async () => {
    const connectionString = env.HYPERDRIVE?.connectionString;
    expect(connectionString).toBeTruthy();

    await withPostgresClient(connectionString, async (client) => {
      const who = await client.query<{ current_user: string }>("SELECT current_user");
      expect(who.rows[0]?.current_user).toBe("stockroom_connector");

      await expect(
        client.query("CREATE TABLE public.should_fail_ddl (id int)")
      ).rejects.toThrow();
    });
  });
});
