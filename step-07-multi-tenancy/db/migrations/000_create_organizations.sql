-- Migration 000: Create the organizations table referenced by the seed in 002.
-- Every business row carries org_id; organizations is the parent table for tenants.
CREATE TABLE IF NOT EXISTS organizations (
  org_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'shared',
  region TEXT NOT NULL DEFAULT 'unspecified'
);
