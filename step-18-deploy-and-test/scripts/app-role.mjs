// Lets the stockroom_app role (created by migration 0005) sign in, with a new
// random password, and saves its connection string in a git-ignored file.
//
//   npm run db:app-role                dev branch: writes .env
//   npm run db:app-role:production     production branch: writes .env.production
//
// Add --db=<name> for a dedicated company's database (step 7), e.g.
//   npm run db:app-role -- --db=enterprise
// which writes CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE
// (or ENTERPRISE_APP_DATABASE_URL with --production).
//
// Run it after `npm run db:migrate` on each branch (roles belong to a branch).
// Running it again rotates the password; then update whatever uses it (your
// local .env is updated for you; for production, update Hyperdrive with
// `npx wrangler hyperdrive update <id> --connection-string=...`).
//
// The password is never printed. It goes only into the env file:
//   * dev:        CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, which
//                 `wrangler dev` and the tests use in place of Hyperdrive. Pooled
//                 host: locally there is no Hyperdrive to pool connections.
//   * production: APP_DATABASE_URL, the direct host, which you give to
//                 `wrangler hyperdrive create`. Hyperdrive does the pooling
//                 itself, so it should talk to Postgres directly.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import pg from "pg";
import { appKeyFor, dbName, directUrl, envFile, ownerDatabaseUrl, production } from "./owner-env.mjs";

const ROLE = "stockroom_app";
const owner = ownerDatabaseUrl();

// 32 random bytes, well above Neon's 60-bit minimum, using URL-safe characters
// so the connection string needs no escaping.
const password = randomBytes(32).toString("base64url");

const db = new pg.Client({ connectionString: directUrl(owner).toString() });
await db.connect();
try {
  const { rowCount } = await db.query("select 1 from pg_roles where rolname = $1", [ROLE]);
  if (rowCount === 0) throw new Error(`Role ${ROLE} doesn't exist on this branch yet. Run the migrations first.`);
  // ALTER ROLE can't take $1 parameters, so let Postgres quote the password itself.
  const { rows: [{ sql }] } = await db.query("select format('alter role %I login password %L', $1::text, $2::text) as sql", [ROLE, password]);
  await db.query(sql);
} catch (error) {
  console.error(error.message);
  process.exit(1);
} finally {
  await db.end();
}

const app = production ? directUrl(owner) : new URL(owner);
app.username = ROLE;
app.password = password;

const key = appKeyFor(dbName);
const lines = existsSync(envFile) ? readFileSync(envFile, "utf8").split(/\r?\n/).filter((l) => !l.startsWith(`${key}=`)) : [];
while (lines.length && lines.at(-1) === "") lines.pop();
lines.push(`${key}=${app.toString()}`, "");
writeFileSync(envFile, lines.join("\n"));

console.log(`[${dbName}] ${ROLE} can now sign in on ${app.hostname}. Its connection string is in ${envFile} as ${key}.`);
