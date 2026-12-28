Live MCP server: https://learn-mcp-step-18.aqma.workers.dev/mcp

# Step 18 notes: Deploying and testing on claude.ai, Claude Desktop and ChatGPT

Staging: https://learn-mcp-step-18-staging.aqma.workers.dev/mcp

Project defence video: (add the link)

## Branch and commits

Branch `claude/project-thread-w74m7t`, from main at 4ea85c7: prompt 1 (copy) 886e88f, prompt 2 (plan) 30427b7, prompt 3 (environments) 1cf577a, prompt 4 (CI/CD) 43b22c7, prompt 5 (test plan) f95c80b, prompt 6 (release checklist) 5ed9c3b, eval gate optional c6ca582, practice rollback 2045b52, staging on the shared sign-in database da1dcba.

## Environments

The full plan is in `DEPLOYMENT.md`.

| | dev | staging | production |
| --- | --- | --- | --- |
| Worker | local (`npm run dev`) | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Deploy | none | `npm run deploy:staging` (also plain `npm run deploy`), or CI on a merge to main | `npm run deploy:production`, or CI after my approval |
| Neon | shared `dev` branch, direct | shared `dev` branch via the new Hyperdrive `learn-mcp-shared-dev` (+ `-enterprise`) | shared `Production` branch via `learn-mcp-shared` (+ `-enterprise`) |
| D1 sign-in | local | `learn-mcp-step-14-auth` (shared with production) | `learn-mcp-step-14-auth` |
| KV | local | `learn-mcp-staging-config` | step 15's `CONFIG` |
| Queues and Workflow | local | `learn-mcp-step-18-staging-*` | `learn-mcp-step-18-*` |

Decisions I made:

- **No new Neon branches.** Both environments use the two shared branches (Production and dev), and migrations stay backward compatible because deployed steps 04 to 17 read Production too.
- **Staging shares production's sign-in database.** The account already has 10 of 10 D1 databases, and I chose not to delete `learn-mcp-auth` to make room. Staging therefore deploys with the shared `BETTER_AUTH_SECRET`. Accounts are shared, but tokens are not (each token's audience is its own Worker's `/mcp` URL), and business data stays apart (dev branch vs Production branch).
- **The eval gate is optional.** My Anthropic API credit ran out on 4 December 2026, so the CI eval steps skip with a warning when `ANTHROPIC_API_KEY` isn't set. Until it is back, my approval of the production job, after running TEST-PLAN.md on staging, is the release gate.
- **No custom domain yet.** Production stays on `workers.dev`. `DEPLOYMENT.md` shows the route to add, and why every client must reconnect when the URL changes.

A bug found while adding staging: the queue handler picked the events and dead-letter queues by their full names, so staging's prefixed queues would have gone to the wrong handler. It now matches the end of the name (`test/unit/queue-routing.test.ts`).

## Deploys and the practice rollback

- Production: version 43cff9ce (0.18.0), deployed 4 December 2026 with `npm run deploy:production -- --secrets-file .dev.vars.production`.
- Staging: version 013dc827, deployed 4 December 2026 with `npm run deploy:staging -- --secrets-file .dev.vars.staging`.
- Practice rollback: deployed a second production version (96bb29ae, same code), then `npx wrangler rollback 43cff9ce-d711-4a72-b539-2e7aff301675`. `wrangler deployments list` showed 43cff9ce back at 100%, and the server answered as before. It took 6 seconds. Logged in `RELEASE.md`.

## CI/CD

`.github/workflows/step-18-ci.yml`: every push runs the architecture check, typecheck, all tests (including the cross-tenant suite) and the retrieval set. A merge to main deploys staging, runs the eval gate (optional, see above), then waits for my approval to deploy production.

- Local test run: 45 files, 361 tests pass.
- CI on GitHub: (add the result, with a screenshot)
- GitHub setup: environments `staging` and `production` (me as required reviewer), secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`: (done / not yet)

## Cross-client test plan

`TEST-PLAN.md`, run on production on 5 December 2026: claude.ai 42/43, Claude Desktop 42/43, ChatGPT 42/43.

- Row 2.7 (`compare_designs`) failed in all three apps. The cause was the test plan, not the server: its prompt asked to compare "monthly revenue", which isn't one of the comparisons the tool offers (step 17's eval set had the same bug in P17 and fixed it to "revenue by category"). The prompt is now corrected; rerun row 2.7: (result)
- Tenant isolation (section 7): Company B saw none of Company A's orders, reports or policy documents, a member could not invite, and staging and production kept their orders apart.

Screenshots: `claude.png` and `chatgpt.png` (production server), plus `claude-1.png` to `claude-5.png` and `chatgpt-1.png` to `chatgpt-4.png`.

## Practice questions

Practice: (your answers, e.g. 1 B, 2 D, ...) · Score: __/10

## Reflection

**What I learned:**
I learned how to take an MCP server from a local prototype to a real production setup on Cloudflare by isolating dev, staging, and production environments with separate databases and secrets, gating deployments behind automated CI/CD tests, and verifying how the same server behaves differently across Claude and ChatGPT.

**What was hard, and how I got past it:**
Keeping database bindings, environment secrets, and custom domain configurations completely separated so staging tests wouldn't touch live data—and dealing with subtle UI and tool-calling differences between Claude and ChatGPT—was tricky at first, so I used Wrangler environment blocks, scoped Neon branches, and a strict cross-client checklist to test and verify each client step by step.

**What I will learn next on my own:**
Next, I want to explore building intent-driven generative UI dashboards for MCP apps and dig deeper into automated production monitoring, canary rollouts, and usage-based billing for multi-tenant servers.