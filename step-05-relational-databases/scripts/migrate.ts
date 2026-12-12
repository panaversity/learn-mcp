import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createPostgresClient } from "../src/postgres.ts";

const migrationDirectory = resolve("db/migrations");
const migrationPattern = /^\d+_[a-z0-9_-]+\.sql$/i;
const migrationFiles = (await readdir(migrationDirectory))
  .filter((filename) => migrationPattern.test(filename))
  .sort((left, right) => left.localeCompare(right, "en", { numeric: true }));

if (migrationFiles.length === 0) {
  console.log("No numbered SQL migrations found in db/migrations/.");
} else {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("Set DATABASE_URL in the environment file selected by this migration command.");
  }

  const client = createPostgresClient(databaseUrl, "Migration runner");
  let connected = false;

  try {
    await client.connect();
    connected = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    for (const filename of migrationFiles) {
      const alreadyApplied = await client.query<{ name: string }>(
        "SELECT name FROM public.schema_migrations WHERE name = $1",
        [filename]
      );
      if (alreadyApplied.rowCount) {
        console.log(`Already applied: ${filename}`);
        continue;
      }

      const sql = await readFile(join(migrationDirectory, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (name) VALUES ($1)",
          [filename]
        );
        await client.query("COMMIT");
        console.log(`Applied: ${filename}`);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }
  } finally {
    if (connected) {
      await client.end().catch((error: Error) => {
        console.error(`Migration runner PostgreSQL client close error: ${error.message}`);
      });
    }
  }
}
