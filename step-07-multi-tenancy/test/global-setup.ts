// Vitest node globalSetup: provision a throwaway Postgres test DB before any node test file runs.
// Requires a reachable admin Postgres (default local Docker). No secrets printed.
// Pure-logic tests don't need Postgres; real-Postgres tests check TEST_DB_READY / are skipped if it's unset.
// @ts-expect-error -- plain-JS test helper has no type declarations
import { setupTestDatabase } from "./setup-postgres.mjs";

type TestDatabase = {
  connectorUrl: string;
  ownerUrl: string;
  bypassUrl: string;
  TEST_DB: string;
  ENTERPRISE_TEST_DB: string;
  enterpriseConnectorUrl: string;
};
type SetupContext = { provide(key: "testDatabase", value: TestDatabase | null): void };

export default async function globalSetup({ provide }: SetupContext) {
  try {
    const r = (await setupTestDatabase()) as TestDatabase;
    provide("testDatabase", r);
  } catch (err) {
    // Vitest global setup runs separately from test workers; pass readiness through inject/provide.
    provide("testDatabase", null);
    console.warn("[globalSetup] Postgres test DB not available; real-Postgres tests will be skipped.", (err as Error).message);
  }
}
