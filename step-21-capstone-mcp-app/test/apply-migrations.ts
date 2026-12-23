import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

// Migrations are read in Node by vitest.config.ts and passed in as a text binding, so this
// Workers-runtime setup file never imports the Node-only @cloudflare/vitest-plugin package.
type D1Migration = { name: string; queries: string[] };
const migrations = JSON.parse((env as unknown as { TEST_D1_MIGRATIONS: string }).TEST_D1_MIGRATIONS) as D1Migration[];
await applyD1Migrations(env.AUTH_DB, migrations);
