-- Supplier terms must be searchable too (catalog descriptions already have an embedding column).
ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS notes_embedding vector(1024);
CREATE INDEX IF NOT EXISTS suppliers_notes_embedding_hnsw_idx
  ON public.suppliers USING hnsw (notes_embedding vector_cosine_ops);
