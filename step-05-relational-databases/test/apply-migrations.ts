import { env } from "cloudflare:workers";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { applyD1Migrations } from "cloudflare:test";

const migrations = await readD1Migrations("./migrations");
await applyD1Migrations(env.AUTH_DB, migrations);
