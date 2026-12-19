CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  database_binding TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tenants_tier_idx ON tenants (tier);
