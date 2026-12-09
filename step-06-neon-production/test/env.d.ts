import type { D1Migration } from "cloudflare:test";

// Bindings that exist only in the tests (set in vitest.config.ts).
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** The owner role on your dev branch, for test setup only. Empty when .env is missing. */
      TEST_OWNER_DATABASE_URL: string;
    }
  }
}
