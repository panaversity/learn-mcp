CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  tier TEXT NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared')),
  database_binding TEXT NOT NULL DEFAULT 'HYPERDRIVE',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tenants_tier_idx ON tenants (tier);
