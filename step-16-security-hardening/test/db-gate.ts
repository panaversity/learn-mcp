// Step 16: DB-gated tests skip when no Postgres is available (globalSetup sets TEST_DB_READY).
// `describeDb` === `describe` when a real test DB is ready, `describe.skip` otherwise. Hooks that need a DB
// connection must be registered only `if (dbReady)`. See test/global-setup.ts.
import { describe } from "vitest";

/** True when globalSetup provisioned a reachable Postgres test DB. */
export const dbReady = process.env.TEST_DB_READY === "1";

/** describe that skips its suite entirely when no Postgres test DB is available. */
export const describeDb = dbReady ? describe : describe.skip;
