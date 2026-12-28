// Where the database scripts find the OWNER role's connection string.
//
// From step 6 the Worker never sees the owner role: it connects as the
// least-privilege stockroom_app role through Hyperdrive. So the owner's
// connection string is no longer in .dev.vars (the Worker's local secrets).
// It lives in two git-ignored files that only these Node scripts read:
//
//   .env              your dev branch (step-06-dev)    the default
//   .env.production   your production branch (step-06) with --production
//
// A DATABASE_URL already set in your shell wins over both files.
import { existsSync } from "node:fs";

export const production = process.argv.includes("--production");
export const envFile = production ? ".env.production" : ".env";

/** Loads the env file and returns the owner connection string, or exits with a clear message. */
export function ownerDatabaseUrl() {
  // process.loadEnvFile never overwrites a variable already set in the shell.
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(`DATABASE_URL is not set. Add your Neon ${production ? "production" : "dev"} branch's owner connection string to ${envFile} (see .env.example).`);
    process.exit(1);
  }
  return url;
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
