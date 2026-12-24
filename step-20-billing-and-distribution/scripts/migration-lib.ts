import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createPostgresClient } from "../src/postgres.ts";

export const migrationDirectory = resolve("db/migrations");
const migrationPattern = /^\d+_[a-z0-9_-]+\.sql$/i;

export async function listMigrationFiles(): Promise<string[]> {
  return (await readdir(migrationDirectory))
    .filter((filename) => migrationPattern.test(filename))
    // Migrations were added step by step: steps 5-7 used three-digit numbers
    // (001-008) and later steps used four (0001, 0009-0017). A shorter number
    // is older, so it runs first, and within one width the number decides. A
    // plain numeric sort would run 0001 (step 8) before 002 (step 5) and fail
    // on a fresh database.
    .sort((left, right) => {
      const leftWidth = left.match(/^\d+/)?.[0].length ?? 0;
      const rightWidth = right.match(/^\d+/)?.[0].length ?? 0;
      if (leftWidth !== rightWidth) return leftWidth - rightWidth;
      return parseInt(left, 10) - parseInt(right, 10) || left.localeCompare(right);
    });
}

export async function applyMigrations(databaseUrl: string, label: string, connectorPassword?: string): Promise<void> {
  const migrationFiles = await listMigrationFiles();
  if (migrationFiles.length === 0) {
    console.log(`[${label}] No numbered SQL migrations found in db/migrations/.`);
    return;
  }

  const client = createPostgresClient(databaseUrl, `${label} migration runner`);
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
        console.log(`[${label}] Already applied: ${filename}`);
        continue;
      }

      const sql = await readFile(join(migrationDirectory, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [filename]);
        await client.query("COMMIT");
        console.log(`[${label}] Applied: ${filename}`);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    const password = connectorPassword?.trim();
    if (password) {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tmp_connector_pw', $1, true)", [password]);
        await client.query(`
          DO $$
          BEGIN
            EXECUTE format(
              'ALTER ROLE stockroom_connector WITH LOGIN PASSWORD %L',
              current_setting('app.tmp_connector_pw')
            );
          END $$;
        `);
        await client.query("COMMIT");
        console.log(`[${label}] Updated password for role stockroom_connector.`);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        // The failed statement formats the password into its SQL, so neither the
        // message nor the original error is rethrown or printed.
        const reason = error instanceof Error ? error.name : "UnknownError";
        throw new Error(`Could not update the connector role password (${reason}). Nothing was logged.`);
      }
    }
  } finally {
    if (connected) {
      await client.end().catch((error: Error) => {
        console.error(`[${label}] Migration runner PostgreSQL client close error: ${error.name || "Error"}`);
      });
    }
  }
}
