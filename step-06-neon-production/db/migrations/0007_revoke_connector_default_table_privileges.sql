-- 0007: keep connector access limited to the business tables explicitly granted in 0006.
-- Default privileges are scoped to the role that created them. Run this migration as the
-- same owner/migration role that applied 0006 so this REVOKE removes that role's defaults.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM stockroom_connector;
