# Step 08: Search by Meaning with pgvector: Answers That Cite or Abstain

Live `/mcp` URL: `https://learn-mcp-step-08.taha12ok-mcp.workers.dev/mcp`

Date: 1 December 2026

## What this step adds

- `db/migrations/0004_pgvector.sql`: enables the `vector` extension; adds `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line_no`, `content`, `embedding vector(1024)`) with the company in every key; adds `description` and `description_embedding vector(1024)` to `products`; forces row-level security on both new tables with the same `tenant_isolation` policy as step 6; adds HNSW indexes with `vector_cosine_ops`; and backfills the 11 demo product descriptions.
- `src/passages.ts`: splits a document into **one passage per rule**, keeping the rule number, which is the citation.
- `src/embed.ts`: `embedTexts()` calls `@cf/baai/bge-m3` on Workers AI through the `AI` binding and fails loudly unless every vector has exactly 1,024 numbers. A deterministic embedder (hashed words plus character trigrams) is used when `EMBEDDER=test` or there is no AI binding, so tests and CI need no network.
- `src/search.ts`: the retrieval SQL. Cosine distance (`<=>`), the question's embedding sent as `$2::vector`, the company always `$1`, `SIMILARITY_THRESHOLD = 0.4`, at most 3 passages.
- `src/policies.ts` and `policies/demo-policies.json`: three sample policies (discounts, returns, credit terms, five numbered rules each) and 11 product descriptions. Two tiers: **standard allows 10%** on a first order, **enterprise 5%**, which is how two companies get different answers to the same question.
- `evals/retrieval.json`: twelve questions, six per company (five the policies answer, one they do not).
- `test/retrieval.test.ts` (`npm run eval:retrieval`): the measured run, plus the static tenant-isolation checks for the new tables.
- `scripts/embed.mjs` (`npm run embed`): the command-line twin of `load_demo_policies`, for people who prefer the terminal. It needs `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`; the tool needs neither, because it embeds through the Worker's own binding.

## Tools

From step 6: `describe_schema`, `list_orders`, `list_customers`, `list_products`, `get_sales_summary`, `create_order`, `answer_business_question`, `compare_designs`, `seed_my_company_data`, `list_company_members`.

Added in step 8:

| Tool | What it does |
| --- | --- |
| `search_sales_policy` | Embeds the question, finds the three nearest passages **for the signed-in company only**, returns each with document, rule number and similarity. Below the threshold it returns `abstained: true` and tells the model to say the policies do not cover it. |
| `find_products` | Finds products from what the customer needs, over the embedded descriptions. |
| `add_policy_document` | Admin only. Splits the document into one passage per rule, embeds them, and replaces the previous version of that document in one transaction. |
| `load_demo_policies` | Admin only. Loads the sample policies (`standard` or `enterprise`) and embeds the catalogue descriptions, so both search tools have data without a command line. |

## How I ran it

```bash
# Neon console: branch `step-08` from `step-07` (or the same branch, pgvector is
# enabled by migration 0004 when you run it).
npm install
npx wrangler d1 create learn-mcp-step-08-auth            # paste database_id into wrangler.jsonc
npx wrangler hyperdrive create stockroom-step-08 --connection-string="<pooled, production branch>"   # paste id
npx wrangler hyperdrive update <id> --caching-disabled
npx wrangler secret put BETTER_AUTH_SECRET
npm run db:migrate          # 0001 → 0004, including create extension vector
npm run db:migrate:local    # local D1 for auth
npm run deploy
```

There is no secret for Workers AI: the `AI` binding in `wrangler.jsonc` is enough, and the free daily allowance covers this server.

## How I tested it

- `npx tsc --noEmit` — clean.
- `npm test` — **50 tests pass** (6 files: auth, D1 schema, roles, fixed SQL, tenant isolation, retrieval).
- `npm run eval:retrieval` — **found in the top three: 10/10 (100%); correct abstentions: 2/2; threshold 0.4**. Every answerable question put the expected rule at position 1; the two off-topic questions scored 0.194 and 0.269, well below the threshold.
- All four migrations apply cleanly in order to a real Postgres 17. pgvector is not available in this offline sandbox, so that run swapped `vector(1024)` for `text` and dropped the `create extension` and HNSW statements: everything else in 0004 ran for real, including the forced policies on both new tables, the grants, and the description backfill (11 of 11 demo products). The vector column, the extension and the indexes are verified on Neon by `npm run db:migrate`.
- Manual client test: see `claude.png` and `chatgpt.png` in this folder.

## Decisions worth remembering

- **Passages are rules, not documents.** A whole document averages several unrelated rules into one vector, and its citation points at nothing. One rule per passage makes the citation checkable and the ranking sharper.
- **The same model must embed both sides.** Passages and questions both go through `@cf/baai/bge-m3`; the dimension check (1,024) is the guard against a silent mismatch that would make every search meaningless.
- **Abstain rather than answer.** A confident answer from the closest wrong rule costs a client money. Below 0.4 the tool returns `abstained: true` and a message telling the model to say the policies do not cover it.
- **No separate vector database.** Vectors live in Neon, in tables under the same forced row-level security as the sales data, so search adds no new copy of the data and no new place to enforce tenancy. Hyperdrive caching stays off for the same reason.
- **Embedding happens outside the transaction.** A slow model call must not hold a row lock, and if it fails, nothing is written.
- **A deterministic embedder for tests.** CI never calls the model, so a change in ranking is a change in our code, not in the network.
- **`load_demo_policies` beside `npm run embed`**: the tool needs no API token, and it is the path a non-technical user can actually take. The script stays for people who want the terminal.

## Prompts that work in both clients

1. "Can I give a new customer 15% off their first order?" (the policy allows 10% on the standard tier — the answer must cite `Discount policy`, rule 1)
2. "Someone opened the box and wants their money back. What restocking fee applies?" (cite `Returns policy`, rule 2)
3. "What is our policy on parental leave?" (must abstain: the policies do not cover it)
4. "Find me something to keep a small office warm in winter" (finds the Heater by meaning)
5. "Add a policy document: id `warranty`, title `Warranty`, rules: 1. …" (admin only; members get a permission error)
