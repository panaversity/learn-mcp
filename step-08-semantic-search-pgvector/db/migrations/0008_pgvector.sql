-- Step 08: search by meaning with pgvector, inside the same Neon DB, same tables, same FORCE RLS.
-- enables pgvector; adds policy_documents + policy_passages; adds products.description + description_embedding.
-- company (org_id) in every key; org-scoped; no cross-tenant; connector read/write; no TRUNCATE; applied to every tenant DB.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
    org_id      text NOT NULL,
    document_id text NOT NULL,
    title       text NOT NULL,
    content     text NOT NULL,           -- original full document (kept; passages derive from it)
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS policy_passages (
    org_id      text NOT NULL,
    document_id text NOT NULL,
    line        integer NOT NULL,        -- one passage per rule; citation line number
    content     text NOT NULL,
    embedding   vector(1024),            -- bge-m3, 1,024 dimensions; NULL until embedded
    PRIMARY KEY (org_id, document_id, line),
    FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- products by meaning: one plain sentence + embedding per product
ALTER TABLE products ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- seed one plain sentence per existing sample product (then embed).
-- `products` has FORCE row-level security (0006), so this owner-side migration must set the tenant in the
-- SAME transaction or the UPDATE silently matches 0 rows. Mirrors the pattern documented in 0005.
SELECT set_config('app.tenant_id', 'org-demo', true);
UPDATE products SET description = 'Pragmatic Programmer: a practical software-craftsmanship book.' WHERE product_id='prod-1' AND org_id='org-demo' AND description IS NULL;
UPDATE products SET description = 'Mechanical Keyboard: a durable tactile keyboard for daily typing.' WHERE product_id='prod-2' AND org_id='org-demo' AND description IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_connector;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM stockroom_connector;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM CURRENT_USER;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.policy_documents','public.policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', replace(t,'.','_')||'_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %s FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', replace(t,'.','_')||'_tenant_isolation', t);
  END LOOP;
END $$;

-- supports the org-scoped document join/delete without a sequential scan
CREATE INDEX IF NOT EXISTS policy_passages_org_document_idx ON policy_passages (org_id, document_id);

-- vector index for nearest-neighbour (HNSW + cosine); check EXPLAIN at size. org_id still scopes RLS.
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
