import { applyMigrations } from "./migration-lib.ts";

type Target = { label: string; databaseUrl?: string; connectorPassword?: string };

const targets: Target[] = [
  { label: "shared", databaseUrl: process.env.DATABASE_URL, connectorPassword: process.env.CONNECTOR_DB_PASSWORD },
  {
    label: "enterprise",
    databaseUrl: process.env.DATABASE_URL_ENTERPRISE,
    connectorPassword: process.env.CONNECTOR_DB_PASSWORD_ENTERPRISE
  }
];

const selected = targets.filter((t) => t.databaseUrl?.trim());
if (selected.length === 0) {
  throw new Error(
    "Set DATABASE_URL (shared) and/or DATABASE_URL_ENTERPRISE in the selected env file before running db:migrate:all."
  );
}

for (const target of selected) {
  console.log(`\n== Migrating ${target.label} tenant database ==`);
  await applyMigrations(target.databaseUrl!, target.label, target.connectorPassword);
}
