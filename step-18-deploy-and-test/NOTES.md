Live MCP URL: https://learn-mcp-step-18.taha12ok-mcp.workers.dev/mcp

# Step 18 - Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## What I added
- Copied step 17 code and renamed the Worker to `learn-mcp-step-18` (version 18.0.0).
- Environments: the top-level config is production; `env.staging` is a second Worker (`learn-mcp-step-18-staging`) with its own name, vars, queues and Workflow. Deploy them with `npm run deploy` and `npm run deploy:staging`.
- `GET /version`: reports the Worker, `environment`, Cloudflare version id, tag and deploy time. The `/mcp` log line now carries the same `version`.
- Separate queues and Workflow for this step (`order-imports-step-18`, `sales-report-step-18`) so deploying it does not take step 17's queue consumer.
- `.github/workflows/ci.yml`: tests for step 17 and step 18 on every push, then staging deploy -> evals gate -> manual approval -> production deploy -> smoke test. Deploys stay off until the repository variable `DEPLOY_ENABLED=true` is set.
- `scripts/eval-gate.mjs` + `npm run eval:gate`: fails the release when the eval pass rate is below `EVAL_MIN_PASS_RATE` (0.9 by default). `evals/prompts.json` now names tools the server really registers.
- `TEST-PLAN.md`: the cross-client checklist for all 30 tools and 3 widgets in claude.ai, Claude Desktop and ChatGPT.
- `RELEASE.md`: release checklist, gradual rollout, what to watch, and the practice rollback.

## What is shared with step 17 on purpose
Staging and production both point at the same demo Neon branch and auth database
as step 17, so the sample data and my account are already there to test with. A
real production setup gives each environment its own Neon branch and D1 database;
the commands for that are in the comments in `wrangler.jsonc`.

## Deploy checklist (learner runs on Windows)
1. Create this step's queues (once):
   - `npx wrangler queues create order-imports-step-18`
   - `npx wrangler queues create order-imports-step-18-dlq`
2. Secrets for production: `npx wrangler secret put BETTER_AUTH_SECRET` and `npx wrangler secret put CONFIRMATION_SECRET`.
3. Deploy: `npm run deploy`.
4. Check `https://learn-mcp-step-18.taha12ok-mcp.workers.dev/version` and the two discovery URLs from step 17.
5. Add the connector in Claude, sign in, run the screenshot prompt.
6. Add the connector in ChatGPT, sign in, run the same prompt.
7. Save `claude.png` and `chatgpt.png` in this folder.
8. `npm test` locally, then tag `step-18-done` and push.

## Staging (optional but it is the step's point)
1. `npx wrangler queues create order-imports-step-18-staging`
2. `npx wrangler queues create order-imports-step-18-staging-dlq`
3. `npx wrangler secret put BETTER_AUTH_SECRET --env staging` and `npx wrangler secret put CONFIRMATION_SECRET --env staging`
4. `npm run deploy:staging`
5. `curl https://learn-mcp-step-18-staging.taha12ok-mcp.workers.dev/version` -> `"environment":"staging"`
6. Practice rollback on staging: change something visible, `npm run deploy:staging`, `npx wrangler rollback --env staging`, check `/version` went back.

## CI (optional, needs a Cloudflare API token)
Repository secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`, `MCP_EVAL_TOKEN`.
Repository variables: `DEPLOY_ENABLED=true`, `STAGING_MCP_URL`, `PRODUCTION_URL`, `EVAL_MIN_PASS_RATE=0.9`.
Environments `staging` and `production`, with required reviewers on `production` so the release waits for a human.

## Evidence
- `claude.png`: production session in claude.ai or Claude Desktop with a tool result or widget.
- `chatgpt.png`: the same in ChatGPT against the production server.
- Practice rollback: version before ______, after ______, time taken ______.
