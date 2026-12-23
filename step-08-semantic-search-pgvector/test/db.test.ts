import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";

// These tests talk to your real Neon dev branch from inside the Workers
// runtime, through the HYPERDRIVE binding (locally: the stockroom_app
// connection string in .env), so they prove the Worker itself can reach Neon,
// and as which role. Without .env (for example on a fresh clone) they are
// skipped, and the rest of the suite still runs.
const url = env.HYPERDRIVE.connectionString;

describe.skipIf(!env.TEST_OWNER_DATABASE_URL)("Neon connection from the Worker", () => {
  it("runs a query and closes the connection", async () => {
    const row = await withDb(url, async (db) => {
      const { rows } = await db.query<{ db: string; one: number }>("select current_database() as db, 1 as one");
      return rows[0];
    });
    expect(row).toEqual({ db: "neondb", one: 1 });
  });

  it("closes the connection even when the query fails", async () => {
    let closed = false;
    await expect(
      withDb(url, async (db) => {
        // pg emits "end" once the connection is fully closed.
        db.on("end", () => (closed = true));
        await db.query("select * from table_that_does_not_exist");
      }),
    ).rejects.toThrow(/does not exist/);
    expect(closed).toBe(true);
  });

  it("connects as the least-privilege role, which can't skip row-level security", async () => {
    const role = await withDb(url, async (db) => {
      const { rows } = await db.query<{ name: string; bypassrls: boolean; superuser: boolean }>(
        "select rolname as name, rolbypassrls as bypassrls, rolsuper as superuser from pg_roles where rolname = current_user",
      );
      return rows[0];
    });
    expect(role).toEqual({ name: "stockroom_app", bypassrls: false, superuser: false });
  });

  it("refuses schema changes and TRUNCATE for the Worker's role", async () => {
    // Each attempt runs in a transaction that is always rolled back, so even a
    // wrongly granted right would change nothing.
    const attempts = {
      create: "create table should_not_exist (id int)",
      alter: "alter table orders add column should_not_exist int",
      truncate: "truncate order_items",
      drop: "drop table order_items",
    };
    for (const [name, sql] of Object.entries(attempts)) {
      await withDb(url, async (db) => {
        await db.query("begin");
        try {
          await expect(db.query(sql), name).rejects.toThrow(/permission denied|must be owner/);
        } finally {
          await db.query("rollback");
        }
      });
    }
  });
});
