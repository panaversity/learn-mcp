import { env } from "cloudflare:workers";
import { beforeAll } from "vitest";
import schema from "../migrations/0001_auth.sql?raw";

/**
 * Every test file gets its own empty local D1 database, so each one applies the
 * migration first. Better Auth checks the schema when it starts, exactly as it
 * does in the deployed Worker.
 */
beforeAll(async () => {
  await env.DB.exec(schema);
});
