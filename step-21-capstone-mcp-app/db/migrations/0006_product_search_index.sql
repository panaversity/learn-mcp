create index products_description_embedding_idx
  on products using hnsw (description_embedding vector_cosine_ops);
