import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";

// TEST_MIGRATIONS is read on Node in vitest.config.ts; applies ONLY to local workerd test D1.
declare global {
  namespace Cloudflare {
    interface Env { TEST_MIGRATIONS: D1Migration[]; }
  }
}

await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
