Live `/mcp` URL: **https://learn-mcp-step-18.learn-mcp-step-14.workers.dev/mcp** (dev environment, deployed 2026-12-10)
Defence video: https://youtu.be/YtzIf-X3omU

# NOTES - Step 18

## Live /mcp URLs (deployed 2026-12-10)

| Environment | Worker | `/mcp` URL | Version ID |
| --- | --- | --- | --- |
| dev | `learn-mcp-step-18` | `https://learn-mcp-step-18.learn-mcp-step-14.workers.dev/mcp` | `eeb2ead3-7231-48c9-9788-b94fbc12e42f` |
| staging | `learn-mcp-step-18-staging` | `https://learn-mcp-step-18-staging.learn-mcp-step-14.workers.dev/mcp` | `eb50667b-f80f-4e0b-8bfd-726f34a8ce50` |
| production | `learn-mcp-step-18-production` | `https://learn-mcp-step-18-production.learn-mcp-step-14.workers.dev/mcp` | `c5d1433b-c3cd-4542-9284-ac755b9d172b` |

- Auth: OAuth (Better Auth); connect from claude.ai / Claude Desktop / ChatGPT. Each environment serves its own sign-in page at `/sign-in`.
- Signing up at `/sign-up` creates the account and (database hook) its own company with an admin membership, so a new user can authorize straight away.
- **Custom domain: not available.** The Cloudflare account owns no zone, so production runs on its `workers.dev` hostname instead of `mcp.<domain>` (a deviation from the README's custom-domain goal; add a zone and a `routes` entry to change it).

## Resources per environment (fully separated, no shared data)

| Environment | D1 (auth) | KV (settings) | Hyperdrive (query caching OFF) | Neon branch | Queues / Workflow / DO |
| --- | --- | --- | --- | --- | --- |
| dev | `learn-mcp-step-18-auth` (`cf5bfe31-379d-49c8-a1b9-c3304d15f0b8`) | `learn-mcp-step-18-settings` (`513462ec91b2434baff1812867b8c8b7`) | `adfd101f297e425c942f49cde29f33e8` | `step-18` (`br-quiet-waterfall-bee8svwu`) | `learn-mcp-step-18-*` / `learn-mcp-step-18-generate-sales-report` / `UserState` |
| staging | `learn-mcp-step-18-staging-auth` (`5026671a-c4fa-467e-acc1-08291b4b5d0f`) | `learn-mcp-step-18-staging-settings` (`2c2b4c34c9c14738bc60a65658cbedf9`) | `dabb3c095d2e4accaa144fa0b14beb0d` | `step-18-staging` (`br-floral-math-beibgxke`) | `learn-mcp-step-18-staging-*` / `learn-mcp-step-18-staging-generate-sales-report` / `UserState` |
| production | `learn-mcp-step-18-production-auth` (`b3906cc2-567c-445c-9d5d-ccfc44deefe1`) | `learn-mcp-step-18-production-settings` (`c9197a59b96c4c1f8c7098263f8cbaee`) | `1bbd7baa9b724b68b89934cb5799ca4b` | `step-18-production` (`br-solitary-tooth-benpcbg8`) | `learn-mcp-step-18-production-*` / `learn-mcp-step-18-production-generate-sales-report` / `UserState` |

- Secrets: `BETTER_AUTH_SECRET` set per environment with `wrangler secret put` (different random value per env; never committed). `BETTER_AUTH_URL` is a non-secret var set to each environment's deployed origin. Neon passwords live only inside each Hyperdrive config.
- Deploy blockers fixed (the same ones step 17 hit): `"alias": { "zod/v4": "zod" }` (otherwise `ZodLazy is not a constructor`, code 10021) and `new_sqlite_classes` for `UserState` (free plan rejects `new_classes`, error 10097).
- Step 17's `/sign-in`, `/sign-up`, `/consent` and `/select-company` OAuth pages were missing from this step (the routes returned 404), so they were ported from step 17 and wired into `src/index.ts`.

## Verification (2026-12-10)

- All three environments: `/mcp` without a token answers 401 with `WWW-Authenticate` pointing at that environment's own `/.well-known/oauth-protected-resource/mcp`; the well-known document returns 200; `/sign-in`, `/sign-up`, `/consent` and `/select-company` return 200 HTML.
- `npm run typecheck`: passes (`wrangler types` + `tsc`, exit 0).
- `npm run architecture`: passes (`ARCHITECTURE CHECK: OK`).
- `npm test` against a disposable local Postgres 17 + pgvector (Docker): **171 passed, 0 skipped, 22 files**, including the RLS / cross-tenant isolation suite, order imports and events/outbox.
- `npm run test:workers`: **not runnable on this Windows machine** - `@cloudflare/vitest-plugin` fails to resolve `bufferutil`/workerd natives (known Windows module-resolution issue). Run it in CI (Linux) instead.
- Two gaps found and fixed in this pass: (1) `db/migrations/0010_events.sql` was missing the `GRANT USAGE, SELECT ON SEQUENCE events_outbox_seq_seq, events_seq_seq TO stockroom_connector`, so `create_order` failed against a real database (same fix as step 16); the grant was also applied by hand to the three Neon branches, whose migrations were already recorded. (2) `test/step11.node.test.ts` could not load because the `cloudflare:workers` shim and its `vitest.node.config.ts` alias were missing (both copied from step 16).

## Cross-client verification (2026-12-10)

- Tested in Claude and ChatGPT against the deployed server and walked through `CROSS-CLIENT-TEST-PLAN.md`; screenshots are committed in this folder as `claude.png` and `chatgpt.png`, plus extra views `claude1.png`, `claude2.png` and `chatgpt1.png` to `chatgpt3.png`.
- The policy-search bug found while testing (ambiguous `content` column in `search_sales_policy`) is fixed and redeployed to all three environments; the demo tenant of the dev branch also got clearly labelled `*-demo-*` sample rows for orders, customers and products.

## Still to do by the learner

- **Project defence:** record it (it works, one tool end to end, one tenant-isolation decision, one change you made) and paste the link below.
- **CI:** `.github/workflows/ci.yml` has never run. It needs the GitHub environments and secrets listed in `SECRETS.md`, and in this bootcamp layout it sits inside the step folder, so copy it to the fork's repo root with a `working-directory: step-18-deploy-and-test` (or equivalent) before GitHub can run it.
- **Eval gate:** `npm run evals` needs `ANTHROPIC_API_KEY` and a staging MCP access token, which are not on this machine.
- **Practice rollback:** done - see `RELEASE-CHECKLIST.md` section 8.
- **Reflection:** written below.

## Project defence

- **Project defence link:** `https://<your-defence-url>`  <!-- TODO: record the defence and paste the real link -->

## Reflection

### What I learned

Running one MCP server in three fully separated environments is mostly a resource-mapping exercise: each environment needs its own Worker, D1, KV, Hyperdrive config in front of its own Neon branch, queues, Workflow, Durable Object namespace and secrets - and tenant isolation must never rely on that separation alone, because RLS and the membership re-checks still do the real work.

### What was hard and how I got past it

The deployed server hid its failures: `search_sales_policy` returned only a generic error until I traced the SQL and found the ambiguous `content` column (step 17 had fixed it, but the fix never came into step 18), and `create_order` failed against a real database until I restored the missing bigserial sequence grant. Running the whole suite against a disposable pgvector Postgres turned both into concrete errors I could fix, and redeploying to all three environments confirmed it.

### What I will learn next on my own

I want to learn CI/CD properly - GitHub Actions environments with manual approval and an eval gate before production - and practise gradual rollouts with real traffic, because my deploys are still manual.

### Evidence links

<!-- TODO: paste real links (CI run, deploy log, eval results, traces) after they exist. Deployment is recorded above. -->
