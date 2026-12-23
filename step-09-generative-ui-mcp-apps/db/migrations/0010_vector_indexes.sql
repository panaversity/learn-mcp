-- 0010: HNSW vector indexes (book lesson 19.13 and field guide F4).
--
-- Without an index, a search by meaning is EXACT: Postgres reads the company's
-- passages (through the primary key, which starts with org_id) and sorts them
-- by distance. At a few dozen rules per company that is the fastest plan, and
-- the planner keeps choosing it even with these indexes in place
-- (npm run db:explain shows both plans).
--
-- An HNSW index is a graph of near neighbours. It answers "the nearest few"
-- without reading every row, at the cost of exactness (it may miss a true
-- neighbour). It starts to matter at many thousands of passages per company,
-- when reading and sorting all of them takes noticeable time.
--
-- Two cautions for when it does matter:
--   * It serves only ORDER BY <distance> ... LIMIT, with the same operator as
--     its op class (vector_cosine_ops for <=>). Our queries have that shape.
--   * The index holds every company's vectors. It picks its nearest candidates
--     (hnsw.ef_search, 40 by default) first and filters by company after, so a
--     company with a small share of a big table could get fewer than three
--     results. pgvector 0.8 can keep scanning until it finds enough:
--     set_config('hnsw.iterative_scan', 'relaxed_order', true) in the search's
--     transaction. Check with the question set before switching it on.
--
-- Defaults: m = 16 links per node, ef_construction = 64 (Neon's pgvector docs).
create index if not exists policy_passages_embedding_hnsw
  on policy_passages using hnsw (embedding vector_cosine_ops);

create index if not exists products_description_embedding_hnsw
  on products using hnsw (description_embedding vector_cosine_ops);
