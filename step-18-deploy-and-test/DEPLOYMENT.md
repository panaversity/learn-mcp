# DEPLOYMENT.md: environments for learn-mcp-step-18

Step 18, prompt 2. The production setup for Stockroom's sales server: three environments, what each one binds, where its secrets live, and how a change moves from a laptop to paying customers.

## The three environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Runs where | your laptop (`npm run dev`) and the tests | Cloudflare, Worker `learn-mcp-step-18-staging` | Cloudflare, Worker `learn-mcp-step-18` |
| Wrangler | top level, run by `npm run dev` | `env.staging` (`npm run deploy:staging`) | top level (`npm run deploy:production`) |
| URL | `http://localhost:8787` | `https://learn-mcp-step-18-staging.aqma.workers.dev` | `https://learn-mcp-step-18.aqma.workers.dev` (a custom domain later, see below) |
| Who uses it | you | you, CI and the eval account | Stockroom's customers |
| Deployed by | nobody | CI, on every merge to `main` | CI, after a manual approval |

Why three: a change is tested on your laptop, proven on a copy of production that real clients can connect to (staging), and only then released. Staging has to be a real Worker on a real URL, because Claude and ChatGPT can only connect to a public HTTPS server.

## What each environment binds

Each environment gets its own Worker, so its own Durable Objects come for free (a Durable Object namespace belongs to its Worker). Everything else is listed here.

| Binding | dev | staging | production |
| --- | --- | --- | --- |
| Neon (`HYPERDRIVE`) | the shared `dev` branch, direct (`.env`) | the shared `dev` branch, through a new shared config `learn-mcp-shared-dev` | the shared `Production` branch, through `learn-mcp-shared` |
| Neon enterprise (`HYPERDRIVE_ENTERPRISE`) | `dev` branch of learn-mcp-enterprise, direct | new shared config `learn-mcp-shared-dev-enterprise` | `learn-mcp-shared-enterprise` |
| D1 sign-in (`DB`) | local D1 (Miniflare) | `learn-mcp-step-14-auth`, shared with production (10 of 10 D1 databases; your choice, 2026-12-04) | `learn-mcp-step-14-auth` (shared with steps 04 to 17) |
| KV (`CONFIG`) | local | a new `learn-mcp-staging-config` | step 15's namespace (shared) |
| Queues | local | `learn-mcp-step-18-staging-order-imports` (+ `-dlq`, `-events`) | `learn-mcp-step-18-order-imports` (+ `-dlq`, `-events`) |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Durable Objects | local | `UserState`, `CompanyEvents` in the staging Worker | the same classes in the production Worker |
| Workers AI | remote (your login) | the account's AI | the account's AI |
| Cron (outbox sweep) | off | every 5 minutes | every 5 minutes |

Rules this keeps:

- **No tenant data or settings are shared between staging and production.** Different Neon branch, KV, queues and Durable Objects. Only sign-in (D1) is shared: the same accounts and company ids work on both, but a token works only on the Worker it was issued for (its audience is that Worker's `/mcp` URL), and each company's business data on staging lives on the dev branch.
- **Hyperdrive caching stays off** in every config, for the row-level security reason in `wrangler.jsonc`.
- **Neon stays on the two shared branches** (`Production`, `dev`), as agreed on 2026-12-03, so no new branch per environment. Migrations must stay backward compatible, because deployed steps 04 to 17 read the same Production branch.
- **Wrangler does not inherit bindings into a named environment**, so every binding is written out again under `env.staging` and `env.production`. A missing one fails the deploy rather than silently pointing staging at production.

## Secrets per environment

Never in `wrangler.jsonc` and never committed. `secrets.required` lists the names only, so CI can build the types.

| Secret | dev (`.dev.vars`) | staging (`.dev.vars.staging`) | production (`.dev.vars.production`) |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | local random | step 14's shared value (staging shares the D1 whose signing key it encrypts) | step 14's shared value (it encrypts `learn-mcp-step-14-auth`'s key) |
| `CONFIRM_STATE_KEY` | local random | its own random value | its own random value |

Upload with `npm run deploy:staging -- --secrets-file .dev.vars.staging` and `npm run deploy:production -- --secrets-file .dev.vars.production`. `npm run deploy` is staging, so a habit from earlier steps never releases to customers by accident. `npm run deploy:check` dry-runs both builds and lists each one's bindings, so you can see staging points at none of production's resources. A secrets file holds only these two keys: `--secrets-file` uploads every key in it, and a secret overrides a var of the same name.

CI secrets (GitHub repository settings, never in the repo): `CLOUDFLARE_API_TOKEN` (Workers deploy rights only), `CLOUDFLARE_ACCOUNT_ID`, and for the eval gate `ANTHROPIC_API_KEY`, `EVAL_EMAIL`, `EVAL_PASSWORD` (a staging-only eval account).

**The eval gate is optional.** Since 2026-12-04 there is no Anthropic API credit, so `ANTHROPIC_API_KEY` is not set. Without it (or without the eval account secrets) the eval job skips its steps with a warning instead of failing, and the release still waits for the production approval. Until the key is back, that approval is the only gate: run TEST-PLAN.md on staging before approving. Add the secrets back to turn the gate on again.

## Custom domain

A custom domain needs a domain whose DNS is on this Cloudflare account. Then it is one route:

```jsonc
"routes": [{ "pattern": "mcp.example.com", "custom_domain": true }]
```

in the top level (production), plus `BETTER_AUTH_URL` changed to `https://mcp.example.com`. Changing the URL changes the token audience (`<origin>/mcp`), so every client must reconnect once. Until there is a domain, production stays on `workers.dev`.

## How a change reaches production

1. Push a branch: CI runs the architecture check, typecheck and tests.
2. Merge to `main`: CI runs them again, then deploys to **staging** and runs the cross-tenant suite and the automated evals against it.
3. A person approves the **production** job in GitHub (a protected environment). CI deploys a new version of the production Worker.
4. Watch the logs and traces (OBSERVABILITY.md). If something breaks, roll back with `wrangler rollback` (the release checklist, prompt 6).
