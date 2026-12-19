-- Enable the vector extension for pgvector
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint

-- Create policy_documents table with forced row-level security
CREATE TABLE IF NOT EXISTS policy_documents (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint

-- Create policy_passages table with embedding vector(1024)
CREATE TABLE IF NOT EXISTS policy_passages (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1024)
);
--> statement-breakpoint

-- Add description column to products (one plain sentence per sample product)
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
--> statement-breakpoint

-- Add description_embedding column to products (vector(1024))
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);
--> statement-breakpoint

-- Force row-level security on all new business tables
DO $$
DECLARE
  tbl TEXT;
  business_tables TEXT[] := ARRAY[
    'public.customers',
    'public.categories',
    'public.products',
    'public.orders',
    'public.order_items',
    'staging.flat_sales',
    'policy_documents',
    'policy_passages'
  ];
BEGIN
  FOREACH tbl IN ARRAY business_tables LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL USING (org_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK (org_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      tbl
    );
    -- Close Lesson 19.10 TRUNCATE gap: RLS does not apply to TRUNCATE, so revoke from both roles.
    EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM PUBLIC, stockroom_connector, CURRENT_USER', tbl);
  END LOOP;
END $$;
--> statement-breakpoint

-- Index on policy_passages for fast nearest-neighbour search (HNSW)
-- HNSW indexes the vector; org_id is filtered by RLS/WHERE.
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw_idx
  ON policy_passages USING hnsw (embedding vector_cosine_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS policy_passages_org_id_idx
  ON policy_passages (org_id);
--> statement-breakpoint

-- Grant access to stockroom_connector for the new tables
GRANT SELECT, INSERT ON policy_documents TO stockroom_connector;
GRANT SELECT, INSERT ON policy_passages TO stockroom_connector;
REVOKE ALL ON TABLE policy_documents FROM PUBLIC;
REVOKE ALL ON TABLE policy_passages FROM PUBLIC;
