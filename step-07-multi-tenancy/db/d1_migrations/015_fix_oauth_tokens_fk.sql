-- Fix: Recreate oauth_refresh_tokens and oauth_access_tokens tables without FK on client_id
-- The initial migration created these tables with FK on client_id, but we need to support
-- dynamic clients (CIMD/DCR) where clients aren't pre-registered.

-- ============================================================
-- oauth_refresh_tokens
-- ============================================================

-- Step 1: Create new table without the FK constraint on client_id
CREATE TABLE oauth_refresh_tokens_new (
    token TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    -- Note: No FK on client_id to support dynamic clients (CIMD/DCR)
);

-- Step 2: Copy data from old table
INSERT INTO oauth_refresh_tokens_new (token, client_id, user_id, scope, expires_at, revoked_at, created_at)
SELECT token, client_id, user_id, scope, expires_at, revoked_at, created_at
FROM oauth_refresh_tokens;

-- Step 3: Drop old table
DROP TABLE oauth_refresh_tokens;

-- Step 4: Rename new table
ALTER TABLE oauth_refresh_tokens_new RENAME TO oauth_refresh_tokens;

-- Step 5: Recreate indexes
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_client_id ON oauth_refresh_tokens(client_id);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_user_id ON oauth_refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_expires_at ON oauth_refresh_tokens(expires_at);

-- ============================================================
-- oauth_access_tokens
-- ============================================================

-- Step 1: Create new table without the FK constraint on client_id
CREATE TABLE oauth_access_tokens_new (
    token TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    -- Note: No FK on client_id to support dynamic clients (CIMD/DCR)
);

-- Step 2: Copy data from old table
INSERT INTO oauth_access_tokens_new (token, client_id, user_id, scope, expires_at, revoked_at, created_at)
SELECT token, client_id, user_id, scope, expires_at, revoked_at, created_at
FROM oauth_access_tokens;

-- Step 3: Drop old table
DROP TABLE oauth_access_tokens;

-- Step 4: Rename new table
ALTER TABLE oauth_access_tokens_new RENAME TO oauth_access_tokens;

-- Step 5: Recreate indexes
CREATE INDEX IF NOT EXISTS idx_oauth_access_tokens_client_id ON oauth_access_tokens(client_id);
CREATE INDEX IF NOT EXISTS idx_oauth_access_tokens_user_id ON oauth_access_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_oauth_access_tokens_expires_at ON oauth_access_tokens(expires_at);