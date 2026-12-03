-- HNSW (Hierarchical Navigable Small World) speeds up nearest-neighbour
-- search at the cost of exactness - a true nearest-neighbour search
-- would need to compare against every row, which an index like this
-- approximates instead. At this step's demo scale (a handful of
-- passages per company), the planner correctly ignores it and scans
-- the table directly - a sequential scan over a few rows is cheaper
-- than consulting an index at all. Confirmed with EXPLAIN against a
-- synthetic 2,000-row table in NOTES.md: below roughly that size, this
-- index sits unused; above it, the planner switches to using it.
-- vector_cosine_ops because every search here uses <=> (cosine
-- distance) - an index built for a different distance operator
-- (vector_l2_ops, vector_ip_ops) would simply never be chosen for
-- these queries, by design, not by accident.
create index policy_passages_embedding_hnsw
  on policy_passages using hnsw (embedding vector_cosine_ops);

create index products_description_embedding_hnsw
  on products using hnsw (description_embedding vector_cosine_ops);
