https://learn-mcp-step-08.bashartc14.workers.dev/mcp

## Deployment
- Worker: `learn-mcp-step-08`
- Live MCP URL: `https://learn-mcp-step-08.bashartc14.workers.dev/mcp`
- Deployed version: `69b9689e-15f2-4950-9c3b-cac9cfb03055`
- Shared Hyperdrive: `a01ea8cdac0a4975b83811b61ee23e48` → `ep-withered-firefly-bdtz69h0-pooler.c-8.us-east-2.aws.neon.tech`
- Enterprise Hyperdrive: `dba73413311048a28771073c837d1d61` → `ep-bitter-leaf-bd8c9ytx-pooler.c-8.us-east-2.aws.neon.tech`
- Hyperdrive query caching is disabled on both configurations.

## Retrieval eval
- Command: `npm run eval:retrieval`
- CI command: `TEST_EMBEDDER=true npm run eval:retrieval`
- Found in the top three: `10/10` (`100.0%`)
- Correct abstentions: `2/2` (`100.0%`)
- Incorrect abstentions: `0`
- Incorrect results: `0`
- Threshold: `0.63` with real `bge-m3`; `0.36` with the deterministic test embedder
- Result: `PASS`

## Vector database
- Policy and product embeddings use `@cf/baai/bge-m3`, 1,024 dimensions.
- Policy passages and product descriptions are stored in Neon with `org_id` and forced row-level security.
- Verified through the `stockroom_connector` role: the ABC discount question returns `Maximum 20% discount on orders over $500` at `0.853` similarity.
- Product vector retrieval was verified in Neon; `org_abc` and `org_def` each have 8 products with embeddings.

## Project defence
Not recorded yet.

## Reflection
- What I learned: how semantic search, citations, abstention and tenant-scoped vector queries fit together in an MCP server.
- What was hard: the deployed tool searched the wrong Neon database through Hyperdrive; I compared the Hyperdrive origin with `DATABASE_URL` and verified the connector-role query after fixing it.
- What I will learn next on my own: how to tune retrieval thresholds and evaluate hybrid search with a larger question set.
