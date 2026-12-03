# Step 17 notes: Testing, Evals and Observability

## What this step actually built, in order

1. **Scaffold** from step 16: Worker renamed to `learn-mcp-step-17`, Hyperdrive/KV ids reset to
   placeholders, `MCP_BASE_URL` reset to localhost, Neon branch `step-17` created from `step-16`
   (`br-fragrant-forest-bdpusbay`, parent `br-broad-river-bdrsc7oi`). Verified: `npm install`,
   `npm run build:widgets`, `tsc --noEmit` and the 7 test files that don't need a live database
   (28 tests) all pass unchanged.
2. **Structured logging** (`src/logging.ts`, wired into `src/index.ts`'s `fetch()`): one JSON log
   line per `tools/call` request — tool, orgId, userId, role, tier, duration, HTTP status, outcome
   (`ok`/`error`), and an error type on a thrown exception. Never the call's arguments or response
   body. See the real bug this caught below.
3. **Custom spans** (`src/db.ts`, `src/index.ts`): `neon.query` around the one shared Neon
   connection helper every tool's database access already passes through; `queue.send
   order-imports`/`queue.send events` around the two `sendBatch` calls; `workflow.create
   generate-sales-report` around the Workflow's `.create()` call. All via Cloudflare's own
   `tracing.startActiveSpan` (`cloudflare:workers`), confirmed real by reading the shipped
   `@cloudflare/workers-types` declarations, not assumed from the linked docs alone.
4. **`OBSERVABILITY.md`**: what each log line and span shows, where to find them in the
   Cloudflare dashboard, and the honest gaps (queue-consumer and Workflow-step logging weren't
   converted to the structured format; no alerting).
5. **CI** (`.github/workflows/step-17-tests.yml`, at the repo root — GitHub only reads workflow
   files from `.github/workflows/`, never from inside a step folder): runs `npm test` for this
   step only, scoped by a `paths` filter so later steps get their own workflow file instead of one
   file trying to build every step. See "CI secrets" below for what's needed for it to actually
   pass, not just run.

## A real bug the first logging attempt caused, caught before it shipped

The first implementation wrapped every `server.registerTool`/`registerAppTool` call through a
generic `withToolLogging<Args, Result>` higher-order function, so logging could be added without
touching any of this file's ~30 tool handlers individually. `tsc --noEmit` immediately surfaced
dozens of errors: every handler's destructured arguments (`email`, `cursor`, `question`, ...)
silently became type `any` once routed through the generic wrapper, because
`server.registerTool`/`registerAppTool` are heavily overloaded (zero-arg tool, tool with
`inputSchema`, tool with `outputSchema`, ...) and TypeScript's overload resolution — the thing that
normally gives each handler its own precisely-typed arguments from its own `inputSchema` — breaks
once a generically-typed function sits between the config object and the handler. Loosening the
wrapper's own types to `any` made the compiler stop complaining, but at the real cost of losing
argument type-checking across every tool in the file for a logging feature that didn't need that
trade. Reverted in favor of instrumenting `fetch()` once, reading the tool name from a *clone* of
the incoming request body (so the real, unread request still reaches the MCP handler) — zero
changes to any `registerTool`/`registerAppTool` call site, and `tsc --noEmit` passed clean with no
loosening anywhere. This is the kind of thing `npm run build:widgets && tsc --noEmit` is for:
catching a regression immediately, before it ships, as this step's own README (and book lesson
17.6, "specify, generate, verify") asks for.

## CI secrets

`.github/workflows/step-17-tests.yml` runs `npm test` for this step on every push/PR that touches
`step-17-testing-and-observability/**`. Without secrets configured, the database-backed tests
(`tenancy.test.ts`, `skills.test.ts`, most of `auth.test.ts`) fail in CI the same way they'd fail
locally with no `.dev.vars` — not a bug in the workflow, just no database to reach. For CI to
actually exercise those tests (the submission checklist's own "Tenant isolation: the cross-tenant
suite runs in CI on every push"), add these as repository secrets (your fork's **Settings → Secrets
and variables → Actions → New repository secret**), using this step's own Neon branch credentials
(the same values your local `.dev.vars` has):

- `STEP17_BETTER_AUTH_SECRET`
- `STEP17_REQUEST_STATE_HMAC_KEY`
- `STEP17_DATABASE_URL`
- `STEP17_TENANT_DATABASE_URLS`
- `STEP17_HYPERDRIVE_SHARED`
- `STEP17_HYPERDRIVE_ENTERPRISE`

**Not done in this session**: these secrets were not added to the fork's GitHub repository
settings (this session has no access to do that), so CI has not yet been confirmed actually
passing with the database-backed tests included — only confirmed to have valid YAML and to mirror
exactly what `npm test` already does locally. Add the secrets above, push, and check the Actions
tab to close this gap.

## Test results (this session, same sandbox TCP block to Neon as every prior step)

- The 7 test files that don't touch a live database (`confirm.test.ts`, `injection.test.ts`,
  `user-state.test.ts`, `retrieval.test.ts`, `embed.test.ts`, `imports.test.ts`,
  `retrieval-eval.test.ts` — 28 tests) pass, both before and after the logging/tracing changes.
- `auth.test.ts`'s two non-database tests ("authentication") pass; its two database-backed
  `list_company_members` tests fail with `Connection terminated unexpectedly` — the same sandbox
  limitation documented in every step since step 7, not a regression from this step's work.
- `tenancy.test.ts` and `skills.test.ts` were not re-run in this session beyond what step 16
  already documented (both time out against this sandbox even in isolation).

## Eval set: built, deployed against, blocked on a real API key

`evals/prompts.json` (33 realistic prompts, covering all 28 tools plus two off-topic distractors
expecting no tool call) and `db/run-evals.ts` (sends each one through the real Claude API's MCP
connector against a deployed server) were built — see the "What this step actually built" section
above. Since then, for real:

- **Deployed** to `https://learn-mcp-step-17.maryamfaizan-mcp.workers.dev`, with real Hyperdrive
  (`325eac575faf4bacbcbe7e02b5cf33c5`/`744fc9404c2c46f08f8b40dff69d7974`, freed by deleting
  step-11/step-12's configs — both already pointed at Neon branches deleted in the earlier
  incident, same as step-10 before them) and KV (`bce9523a493f4910ba6631ad25bfbfb2`) ids, and both
  secrets set.
- **The one-time D1 setup** (`evals/README.md`) was run for real against the deployed database,
  and it surfaced two real bugs in what this session had written, both fixed:
  1. The original `oauthClientResource` insert selected `oauthResource.id`, but the column is a
     foreign key to `oauthResource.identifier` (the URL string) — it failed with
     `SQLITE_CONSTRAINT_FOREIGNKEY` until fixed to insert the identifier directly.
  2. PowerShell doubles embedded quotes (`""openid""`) where bash backslash-escapes them
     (`\"openid\"`) — the original doc's bash-style escaping made Wrangler's CLI parser choke on
     the student's real Windows terminal. Fixed and documented.
- **Running `npm run evals` for real** against the deployed server surfaced a third real bug:
  `eval-auth.ts`'s sign-up call had no `Origin` header, and Better Auth's CSRF protection refused
  it outright (`403 MISSING_OR_NULL_ORIGIN`) — never hit inside `test/auth.test.ts`'s Workers test
  runtime, which calls `worker.fetch()` directly with no real HTTP layer to add one. Fixed by
  sending `Origin: baseURL` on both the sign-up and token-exchange calls.
- **The automated live run through the Claude API's MCP connector was not completed**: no funded
  Anthropic API key was available this session. The `Origin`-header fix above was not re-verified
  end-to-end against the real Claude API as a result — it compiles, and the reasoning for it is
  sound (confirmed against Better Auth's own documented CSRF behavior), but "the eval script runs
  clean against a real deployed server" is not something this session actually saw happen through
  `db/run-evals.ts` specifically. If a key becomes available later, run `npm run evals` once and
  check it gets past the sign-up step before trusting the rest of the table it produces.
- **A manual pass in Claude happened instead, and it's real**: this session's own connector to the
  deployed server, for 6 of the 33 prompts (a spread across tool categories, not all 33, under
  time constraints) — see `evals/results.md`. All 6 passed, and the run also confirmed, for real,
  that the deployed server's full stack works: token verification, tenant resolution, the real
  Neon/Hyperdrive connection (`describe_schema` read the real catalog), and a widget-rendering tool
  call (`list_orders`, which returned real order data for `ui://widgets/orders-table.html`).

## Still pending for this step

- **The rest of the manual pass**: the other 27 of 33 prompts, and ChatGPT (developer mode) —
  ChatGPT deferred per this course's standing policy of one end-of-course batch pass across every
  step, not per-step.
- **The automated Claude API run**, blocked on a funded Anthropic API key, per above.
- **CI secrets**, as above — not added to the fork's GitHub settings in this session.
- **Integration/isolation test additions** beyond what step 7-16 already built: the step's own
  plan (prompt 2/3) asks for a fresh pass listing exactly what's tested vs. not across every tool,
  resource, widget, Durable Object, queue consumer, workflow, task and event — not yet written up
  as its own deliverable (the coverage exists piecemeal across `test/*.test.ts` from earlier
  steps, but no single document says so).

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
