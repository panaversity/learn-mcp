import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";

// These tests talk to your real Neon dev branch (DATABASE_URL in .dev.vars),
// from inside the Workers runtime, so they prove the Worker itself can reach
// Neon. Without DATABASE_URL (for example on a fresh clone) they are skipped,
// and the rest of the suite still runs.
const url = env.DATABASE_URL;

describe.skipIf(!url)("Neon connection from the Worker", () => {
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
});
