// Shared gate for real-Postgres suites in the Node pool.
// `test/global-setup.ts` sets TEST_CONNECTOR_URL only when a throwaway Postgres test DB was
// provisioned. Without one, the suite is skipped instead of failing on a missing connection.
import { describe } from "vitest";

export const testDatabaseAvailable = Boolean(process.env.TEST_CONNECTOR_URL);

export const describeDb = describe.skipIf(!testDatabaseAvailable);
