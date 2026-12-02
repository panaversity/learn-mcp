import Database from "better-sqlite3";
import { betterAuth } from "better-auth";
import { Kysely, SqliteDialect } from "kysely";
import { createAuthOptions } from "../src/auth-options";

/**
 * Only used to generate the SQL schema for D1:
 *
 *   npm run db:generate-schema
 *
 * which runs:
 *
 *   npx auth generate --config scripts/auth.config.ts \
 *     --adapter kysely --dialect sqlite --output migrations/0001_auth.sql -y
 *
 * The CLI cannot reach D1 (a binding exists only inside a Worker), so it gets a
 * throwaway in-memory SQLite database: same SQL dialect as D1, and the CLI only
 * needs it to know which models exist. Not imported by the Worker.
 */
export const auth = betterAuth({
  ...createAuthOptions({
    baseURL: "http://localhost:8787",
    secret: "schema-generation-only-secret-not-used-at-runtime",
  }),
  database: {
    db: new Kysely({ dialect: new SqliteDialect({ database: new Database(":memory:") }) }),
    type: "sqlite",
  },
});
