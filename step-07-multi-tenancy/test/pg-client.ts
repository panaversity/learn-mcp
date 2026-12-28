import pg from "pg";

/** Connect a pg.Client; attach error listener; never print connection string or rows. */
export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  return client;
}

export function connectorUrl(): string {
  const url = process.env.TEST_CONNECTOR_URL;
  if (!url) throw new Error("TEST_CONNECTOR_URL not set (globalSetup must run).");
  return url;
}
export function ownerUrl(): string {
  const url = process.env.TEST_OWNER_URL;
  if (!url) throw new Error("TEST_OWNER_URL not set (globalSetup must run).");
  return url;
}
export function bypassUrl(): string {
  const url = process.env.TEST_BYPASS_URL;
  if (!url) throw new Error("TEST_BYPASS_URL not set (globalSetup must run).");
  return url;
}
export function enterpriseConnectorUrl(): string {
  const url = process.env.TEST_ENTERPRISE_CONNECTOR_URL;
  if (!url) throw new Error("TEST_ENTERPRISE_CONNECTOR_URL not set (globalSetup must run).");
  return url;
}
