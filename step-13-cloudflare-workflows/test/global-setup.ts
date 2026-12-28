// Vitest node globalSetup: provision a throwaway Postgres test DB before any node test file runs.
// Requires a reachable admin Postgres (default local Docker). No secrets printed.
// Pure-logic tests don't need Postgres; real-Postgres tests check TEST_DB_READY / are skipped if it's unset.
// @ts-expect-error -- plain-JS test helper has no type declarations
import { setupTestDatabase } from "./setup-postgres.mjs";

export default async function globalSetup() {
  try {
    const r = (await setupTestDatabase()) as { connectorUrl: string; ownerUrl: string; bypassUrl: string; TEST_DB: string };
    process.env.TEST_CONNECTOR_URL = r.connectorUrl;
    process.env.TEST_OWNER_URL = r.ownerUrl;
    process.env.TEST_BYPASS_URL = r.bypassUrl;
    process.env.TEST_DB_READY = "1";
  } catch (err) {
    // no reachable Postgres: leave TEST_DB_READY unset; real-Postgres tests skip. Not a secret.
    process.env.TEST_DB_READY = "0";
    console.warn("[globalSetup] Postgres test DB not available; real-Postgres tests will be skipped.", (err as Error).message);
  }
}
