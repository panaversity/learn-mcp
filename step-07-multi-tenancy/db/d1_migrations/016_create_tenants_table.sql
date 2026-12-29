-- Migration 016: Tenants table — one row per company, with its isolation tier
-- and (for enterprise tenants) the name of its dedicated Hyperdrive binding.
--
-- This lives in D1 (auth database), not Neon: the tenant module needs tier and
-- routing binding before it can open any Neon connection, so it is routing
-- metadata resolved from the verified token, not business data.
CREATE TABLE IF NOT EXISTS tenants (
    org_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tier TEXT NOT NULL DEFAULT 'shared',
    database_binding_name TEXT, -- e.g. 'HYPERDRIVE_BIGBOX' for enterprise tenants
    region TEXT NOT NULL DEFAULT 'unspecified',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Seed the two companies used by the cross-tenant suite and demos.
INSERT INTO tenants (org_id, name, tier, region)
VALUES
    ('acme', 'Acme Distributors', 'shared', 'Pakistan'),
    ('bigbox', 'BigBox Retail', 'enterprise', 'United States')
ON CONFLICT (org_id) DO NOTHING;
