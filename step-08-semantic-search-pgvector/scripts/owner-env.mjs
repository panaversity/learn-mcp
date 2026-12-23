// Where the database scripts find the OWNER role's connection strings.
//
// From step 6 the Worker never sees the owner role: it connects as the
// least-privilege stockroom_app role through Hyperdrive. So the owner's
// connection strings live in two git-ignored files that only these Node
// scripts read:
//
//   .env              your dev branches          the default
//   .env.production   your production branches   with --production
//
// From step 7 there is one tenant database per tier (TENANCY.md):
//
//   DATABASE_URL              the shared database (Neon project learn-mcp,
//                             branch step-08-dev or step-08), Hyperdrive
//                             binding HYPERDRIVE
//   <NAME>_DATABASE_URL       a dedicated company's own database, e.g.
//                             ENTERPRISE_DATABASE_URL (project
//                             learn-mcp-enterprise), binding HYPERDRIVE_<NAME>
//
// Pick one with --db=<name> (default: shared), or all of them with
// scripts that accept --all. A value already set in your shell wins over both files.
import { existsSync } from "node:fs";

export const production = process.argv.includes("--production");
export const envFile = production ? ".env.production" : ".env";

// process.loadEnvFile never overwrites a variable already set in the shell.
if (existsSync(envFile)) process.loadEnvFile(envFile);

/** The database named by --db=<name>, or "shared". */
export const dbName = (process.argv.find((a) => a.startsWith("--db="))?.slice("--db=".length) || "shared").toLowerCase();
if (!/^[a-z][a-z0-9]*$/.test(dbName)) {
  console.error(`--db=${dbName}: use a short lowercase name such as shared or enterprise.`);
  process.exit(1);
}

const ownerKey = (name) => (name === "shared" ? "DATABASE_URL" : `${name.toUpperCase()}_DATABASE_URL`);

/** The Hyperdrive binding the Worker uses for this database (see wrangler.jsonc). */
export const bindingFor = (name) => (name === "shared" ? "HYPERDRIVE" : `HYPERDRIVE_${name.toUpperCase()}`);

/** The env key that holds the stockroom_app connection string for this database. */
export const appKeyFor = (name) =>
  production
    ? name === "shared" ? "APP_DATABASE_URL" : `${name.toUpperCase()}_APP_DATABASE_URL`
    : `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${bindingFor(name)}`;

/** Returns the owner connection string of one database (default: the one --db names), or exits with a clear message. */
export function ownerDatabaseUrl(name = dbName) {
  const url = process.env[ownerKey(name)];
  if (!url) {
    console.error(`${ownerKey(name)} is not set. Add the ${production ? "production" : "dev"} branch's owner connection string for the ${name} database to ${envFile} (see .env.example).`);
    process.exit(1);
  }
  return url;
}

/** Every tenant database in the env file: the shared one first, then each dedicated one. */
export function tenantDatabases() {
  const dedicated = Object.keys(process.env)
    .map((key) => /^([A-Z][A-Z0-9]*)_DATABASE_URL$/.exec(key)?.[1])
    .filter((name) => name && name !== "APP" && !name.endsWith("_APP"))
    .map((name) => name.toLowerCase())
    .sort();
  return ["shared", ...dedicated].map((name) => ({ name, url: ownerDatabaseUrl(name) }));
}

/**
 * Neon's pooled host ends in -pooler. Schema changes and role changes should
 * run over a direct connection, which is the same host name without -pooler.
 */
export function directUrl(url) {
  const direct = new URL(url);
  direct.hostname = direct.hostname.replace("-pooler.", ".");
  return direct;
}
