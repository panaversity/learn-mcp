-- Fix: Recreate oauth_authorization_codes table without FK on client_id
-- The initial migration created this table with FK on client_id, but we need to support
-- dynamic clients (CIMD/DCR) where clients aren't pre-registered.

-- Step 1: Create new table without the FK constraint
CREATE TABLE oauth_authorization_codes_new (
    code TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    scope TEXT NOT NULL,
    code_challenge TEXT,
    code_challenge_method TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    -- Note: No FK on client_id to support dynamic clients (CIMD/DCR)
);

-- Step 2: Copy data from old table
INSERT INTO oauth_authorization_codes_new (code, client_id, user_id, redirect_uri, scope, code_challenge, code_challenge_method, expires_at, created_at)
SELECT code, client_id, user_id, redirect_uri, scope, code_challenge, code_challenge_method, expires_at, created_at
FROM oauth_authorization_codes;

-- Step 3: Drop old table
DROP TABLE oauth_authorization_codes;

-- Step 4: Rename new table
ALTER TABLE oauth_authorization_codes_new RENAME TO oauth_authorization_codes;

-- Step 5: Recreate indexes
CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_client_id ON oauth_authorization_codes(client_id);
CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_user_id ON oauth_authorization_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_expires_at ON oauth_authorization_codes(expires_at);