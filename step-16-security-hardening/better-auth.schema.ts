/**
 * Used ONLY by `npm run auth:generate`, so the Better Auth CLI knows which
 * plugins (and so which tables) the Worker uses. It runs in Node, not in the
 * Worker, so it has no D1 binding and uses placeholder values. It points at an
 * empty in-memory SQLite database (built into Node), so the CLI compares the
 * plugins against nothing and writes every table: exactly what a fresh D1
 * database (also SQLite) needs.
 *
 * Keep the plugin list in step with the Worker's real config. If you add or
 * remove a Better Auth plugin there, add or remove it here too, then
 * regenerate the migration.
 */
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { DatabaseSync } from "node:sqlite";

export const auth = betterAuth({
  baseURL: "https://example.invalid",
  database: new DatabaseSync(":memory:"),
  emailAndPassword: { enabled: true },
  // Rate-limit counters live in D1 (a `rateLimit` table), as in src/auth/auth.ts.
  rateLimit: { enabled: true, storage: "database" },
  // The MCP plugin serves tokens at /oauth2/token, so the jwt plugin's own /token is switched off.
  disabledPaths: ["/token"],
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    mcp({ loginPage: "/sign-in", consentPage: "/consent", resource: "https://example.invalid/mcp" }),
    cimd({
      // Never called during schema generation.
      fetchClientMetadataResource: () => Promise.reject(new Error("not used for schema generation")),
      metadataProfile: "mcp-2026-07-28",
    }),
    organization(),
  ],
});
