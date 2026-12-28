import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Runs before each test file: creates the auth tables in the test D1 database.
// Already-applied migrations are skipped, so running it again is harmless.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
