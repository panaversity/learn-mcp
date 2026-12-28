import { describe, inject } from "vitest";

export interface TestDatabase {
  connectorUrl: string;
  ownerUrl: string;
  bypassUrl: string;
  TEST_DB: string;
  ENTERPRISE_TEST_DB: string;
  enterpriseConnectorUrl: string;
}

declare module "vitest" {
  interface ProvidedContext { testDatabase: TestDatabase | null }
}

export const testDatabaseAvailable = inject("testDatabase") !== null;
export const describeDb = describe.skipIf(!testDatabaseAvailable);
