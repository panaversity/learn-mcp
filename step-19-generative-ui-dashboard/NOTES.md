# Step 19 notes

Live `/mcp` URL: `https://learn-mcp-step-19.taha12ok-mcp.workers.dev/mcp`
(connector URL stays usable after sign-in; `/version` should answer
`{"worker":"learn-mcp-step-19","environment":"production",...}`)

## What this step adds

- `open_dashboard` — one tool, ten intents. The model chooses the intent; the
  server composes the cards; one widget draws them.
- `widgets/_cards.tsx` — the composable library (KPI, chart, table, report, form),
  with one props shape and three formats. The step 09 screens were rebuilt on it.
- `src/dashboard.ts` — the intent catalogue, the card builders and the text
  fallback. Every query keeps the caller's company as `$1`.
- `evals/intents.json` + widget matching in `scripts/evals.mjs` and
  `scripts/eval-gate.mjs` — 20 prompts with the expected tool *and* screen.
- `test/dashboard.test.ts` — the ten intents, company scoping, no writes, empty
  states and the text fallback, all in the Workers runtime.
- Design record and intent map: [DASHBOARD.md](DASHBOARD.md).

## Database, queues and workflow

This fork keeps the bootcamp's demo Neon branch (the one step 18 uses) so the
seeded company, orders and policies are there to test with, and so the earlier
steps stay graded against the data they already have. The account is step 17's
auth database, so the sign-in that worked there works here.

A separate branch and auth database are optional, and are what a real deployment
does:

```bash
# from the step-18 folder, if you want a clean branch for this step
npx wrangler hyperdrive create stockroom-step-19 \
  --connection-string="postgresql://...the step-19 branch..."
# paste the returned id into wrangler.jsonc, then apply the migrations
npm run db:migrate
npx wrangler d1 create learn-mcp-step-19-auth
```

Step 19 has its own queues and workflow, so deploying it does not take the
consumer away from step 18:

```bash
npx wrangler queues create order-imports-step-19
npx wrangler queues create order-imports-step-19-dlq
npx wrangler queues create order-imports-step-19-staging
npx wrangler queues create order-imports-step-19-staging-dlq
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRMATION_SECRET
npm run deploy
```

## Testing this step

1. `npm run typecheck` and `npm test` — 10 new dashboard tests plus the suite
   inherited from steps 9–18.
2. `npm run deploy`, then `GET /version` and the connector sign-in.
3. In Claude and in ChatGPT, ask for two different intents and check that two
   different screens appear:

   - "Open our sales dashboard." → KPI row + revenue chart (`revenue_overview`)
   - "Where are our customers? Break the sales down by city." →
     `city_breakdown`

   The screenshot prompt for the pair: **"Show me a sales summary by month for
   2026, and then open a dashboard of revenue by city."**
4. Save the screenshots here as `claude.png` and `chatgpt.png` (crop out anything
   private). Step 18's `TEST-PLAN.md` still describes the rest of the checks.
5. `EVAL_SET=intents npm run evals` then `npm run eval:gate`, if
   `ANTHROPIC_API_KEY`, `MCP_SERVER_URL` and `MCP_AUTH_TOKEN` are set.
6. Tag `step-19-done` and push, then update the submission form (last step 19 +
   the live URL).

## Evidence

- `npm run typecheck` — clean, including `wrangler types`.
- `npm test` — the full suite passes, dashboard tests included.
- `npx wrangler deploy --dry-run` — production and `--env staging` both resolve
  every binding (AI, Hyperdrive, D1, Durable Object, Workflow, queues).
- Local: `GET /version` reports `learn-mcp-step-19`; `open_dashboard` was driven
  through the MCP handler in tests, not by a browser.

Not checked here: the live deploy, the connectors and the screenshots need the
Cloudflare account, the Anthropic key and a browser, so they happen on the
Windows machine. The widgets were built and inspected, not viewed in a chat
client.

## Reflection: where generative UI helps, and where a fixed UI wins

The long version is in [DASHBOARD.md](DASHBOARD.md#where-a-fixed-ui-is-still-right).
Short version: generative UI wins when the question is open ("how did we do?"),
because the person gets the right screen without learning a dashboard, and one
server answers ten questions with one widget. A fixed UI wins when the task is
fixed — the order form, the paginated order table, and anything destructive,
because those need to look and behave the same every single time.
