# Step 8 notes — search by meaning with pgvector

## What this step does

Step 7's multi-tenant sales server, now able to answer questions about
documents, not just rows: `search_sales_policy` and `find_products`
search by meaning, under the exact same row-level security as every
other table, and cite the document and line they came from or abstain.

## Architecture decisions

- **`policy_documents`/`policy_passages`** (`db/migrations/0007_pgvector.sql`):
  one row per rule, not per document - the row a citation actually
  points at. Forced row-level security, same pattern as every table
  since step 6. `products` gets `description`/`description_embedding`
  columns for `find_products`.
- **`src/embed.ts`'s `Embedder` interface** selects between the real
  `@cf/baai/bge-m3` model (via the `AI` binding) and a deterministic
  test embedder (`EMBEDDER=test`, only ever set in `vitest.config.ts`'s
  own miniflare bindings - never in committed vars). The deterministic
  embedder (`src/deterministic-embed.ts`) is a hash, not a model: same
  text always produces the same vector, which is enough to exercise
  every bit of real plumbing (dimensions, storage, the nearest-
  neighbour SQL, tenant isolation) with no network call, but it cannot
  measure real retrieval quality.
- **`vitest.config.ts` needed `remoteBindings: false`.** Workers AI has
  no local simulator at all (unlike KV, D1 or Hyperdrive) - just
  declaring the `AI` binding made `@cloudflare/vitest-plugin` try to
  open an authenticated proxy session to Cloudflare just to start the
  test runner, even though `EMBEDDER=test` means the Worker's own code
  never calls it. Confirmed by testing: `npm test` failed outright with
  "necessary to set a CLOUDFLARE_API_TOKEN" until this was set.
- **`db/embed.ts`/`db/eval-retrieval.ts` call Workers AI's REST API
  directly** (`db/ai-embed.ts`), not the `AI` binding - there's no
  binding available to a plain Node script outside a Worker. Same
  model, same 1,024-dimension check, just a different transport.
- **Two fixed demo companies** (`demo-company`, reusing `sales.ts`'s
  existing demo org, and a new `demo-company-b`), not real signed-in
  accounts - `evals/retrieval.json` needs a stable company and
  document/line to check against, the same reason `demo-company`
  already existed for `compare_designs`. A real company's own policies
  go through `add_policy_document` instead.
- **`add_policy_document` replaces atomically**: old passages deleted,
  version bumped, new ones inserted, all inside the one transaction
  `forTenant` already wraps the call in - if embedding a later line
  throws, the whole thing rolls back rather than leaving a document
  half-updated.

## Measuring retrieval

- **`evals/retrieval.json`**: twelve questions, six per demo company
  (five the policies answer, one off-topic).
- **`npm run eval:retrieval`** (`db/eval-retrieval.ts`) runs the real
  check: the real model, the real deployed passages, reporting found-
  in-top-3 and abstention rates and printing every question's result so
  the threshold can be tuned by hand.

  **Run for real after deploying**: **found-in-top-3: 10/10.**
  **Correct abstentions: 1/2** at the original `SIMILARITY_THRESHOLD`
  of 0.5 - "Do we offer same-day delivery on any orders?" scored
  0.537/0.506/0.496 against `demo-company`'s policy, just over the old
  threshold, so it answered instead of abstaining. Every genuinely
  correct match (the top-ranked passage for a "found" question) scored
  at least 0.675 (demo-company's return-policy question). Raised
  `SIMILARITY_THRESHOLD` to **0.55** - above the wrong match's 0.537,
  below every correct match's similarity - which fixes the abstention
  to 2/2 without filtering out any real answer (confirmed: this metric
  doesn't depend on the threshold at all, since it only checks whether
  the right line is anywhere in the raw top 3 - it's abstention that
  does).
- **`test/retrieval-eval.test.ts`** is CI's own regression guard - the
  same question set, scored in plain JS with the deterministic
  embedder and no database at all (so it runs anywhere, sandbox
  included). This is **not** a quality measurement: the deterministic
  embedder is a hash, so these numbers (6/10 found-in-top-3, 2/2
  correct abstentions) are a fixed, reproducible baseline for catching
  a change to the ranking or threshold *logic*, not a claim about how
  well the server answers real questions.
- **Hybrid search (search by words beside search by meaning) was
  considered and skipped.** The step's own products have no codes or
  SKUs to search by, and the eval question set is answered well enough
  by vector search alone - there's nothing in this server's own data to
  show hybrid search would help, and the README's own instruction is to
  add it "only if the question set shows it helps."

## Indexes, `EXPLAIN` and cost

- **HNSW index** (`db/migrations/0008_hnsw_index.sql`), `vector_cosine_ops`
  to match the `<=>` operator every search here actually uses - an
  index built for a different operator (L2, inner product) would simply
  never be chosen for these queries.
- **Confirmed with `EXPLAIN ANALYZE` against the real step-08-dev
  database** (via the Neon connector directly, which isn't subject to
  this sandbox's TCP block the way `pg`/Hyperdrive are): at this step's
  own demo scale (20 synthetic passages for one company), the planner
  ignores the HNSW index entirely and scans through the `org_id`
  filter directly (`Index Scan using policy_passages_pkey`,
  ~0.5ms) - cheaper than consulting a graph index at all for a handful
  of rows. Built a synthetic 3,000-row table for one company to find
  where that flips (after an explicit `ANALYZE` - the planner
  underestimated row counts and ignored the index entirely until stats
  were refreshed): the planner switches to
  `Index Scan using policy_passages_embedding_hnsw`, cutting execution
  from ~9.7ms to ~1.6ms. Synthetic data was deleted afterward; the
  indexes themselves stay, applied to all four tenant databases.
- **The real-world implication for this design**: every search here
  filters to one company's own passages first (row-level security and
  the explicit `org_id` filter both do this). The index only pays off
  once a *single* company's own document set genuinely grows into the
  thousands - a shared table that's large *across* many small
  companies may never actually trigger it, because each company's own
  slice stays small. That's a feature of this design, not a problem:
  the isolation boundary and the performance boundary are the same
  filter.
- **Storage, per 1,000 passages**: `vector(1024)` stores as 4 bytes per
  dimension (float4), so ~4.1 KB per embedding column alone;
  1,000 passages is roughly 4 MB of raw vector data, plus the `content`
  text and other columns, plus the HNSW index itself (graph indexes
  like HNSW typically add roughly 1.5-2x the raw vector size for their
  edges) - call it 10-12 MB all in per 1,000 passages. Cheap at any
  realistic scale for this course.
- **Workers AI cost**: `@cf/baai/bge-m3` is priced at 1,075 Neurons per
  million input tokens ($0.012/M tokens), confirmed against Cloudflare's
  own current pricing page. This step's demo passages run roughly 15-25
  tokens each, so embedding 1,000 passages is on the order of 20,000-25,000
  tokens - about 22-27 Neurons, a small fraction of the 10,000 free
  Neurons/day every account gets. Essentially free at this course's
  scale; it would take tens of thousands of passages embedded in a
  single day to approach the free daily allocation.

## Sandbox limitations (same pattern as steps 5-7)

- `wrangler` isn't authenticated here, so `npm run embed` and
  `npm run eval:retrieval` (both need a Cloudflare API token for the
  Workers AI REST calls) can't be run for real from this sandbox.
- Raw Postgres TCP is blocked here too, so `npm test`'s database-backed
  suites (`test/tenancy.test.ts`, `test/auth.test.ts`'s
  `list_company_members`) fail with "Connection terminated
  unexpectedly" - the same limitation, not a new one. Every test that
  doesn't need a live connection (`test/embed.test.ts`,
  `test/retrieval.test.ts`, `test/retrieval-eval.test.ts`) passes.
- The `EXPLAIN` work above was still done for real, though - the Neon
  MCP connector talks to Neon over HTTPS, not a raw TCP socket, so it
  isn't subject to the same block.

## Deployed and measured for real

Deployed to `https://learn-mcp-step-08.maryamfaizan-mcp.workers.dev`
(confirmed: serves the spec-correct 401 challenge, bound to the right
resource URL). `npm run embed` loaded both demo companies' real
passages and demo-company's product descriptions; `npm run
eval:retrieval` ran against them (see "Measuring retrieval" above for
the numbers and the threshold tuning that followed).

## Not yet done

- Cross-client testing (Claude and ChatGPT) with the real deployed
  server - same two users, two companies, cited answer and abstention
  pattern as every step since 7, not yet walked through interactively.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
