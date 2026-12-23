import { applyMigrations } from "./migration-lib.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Set DATABASE_URL in the environment file selected by this migration command.");
}

await applyMigrations(databaseUrl, "shared", process.env.CONNECTOR_DB_PASSWORD);
