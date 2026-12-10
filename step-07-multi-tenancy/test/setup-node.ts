import { inject } from "vitest";
import type { TestDatabase } from "./db-vitest.js";

const database: TestDatabase | null = inject("testDatabase");
if (database) {
  process.env.TEST_CONNECTOR_URL = database.connectorUrl;
  process.env.TEST_OWNER_URL = database.ownerUrl;
  process.env.TEST_BYPASS_URL = database.bypassUrl;
  process.env.TEST_ENTERPRISE_CONNECTOR_URL = database.enterpriseConnectorUrl;
  process.env.TEST_DB_READY = "1";
} else {
  process.env.TEST_DB_READY = "0";
}
