import { Client } from "pg";

/** Create a short-lived PostgreSQL client and handle errors emitted after connect. */
export function createPostgresClient(connectionString: string, label: string): Client {
  const client = new Client({ connectionString });
  client.on("error", (error: Error) => {
    console.error(`${label} PostgreSQL client error: ${error.message}`);
  });
  return client;
}

/** Keep a client scoped to one operation; never retain it across Worker requests. */
export async function withPostgresClient<T>(
  connectionString: string,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  const client = createPostgresClient(connectionString, "Worker");
  let connected = false;

  try {
    await client.connect();
    connected = true;
    return await operation(client);
  } finally {
    if (connected) {
      await client.end().catch((error: Error) => {
        console.error(`Worker PostgreSQL client close error: ${error.message}`);
      });
    }
  }
}
