# Phase 1 audit: Steps 11–21

Audit date: 2026-12-04. This report compares the step READMEs, `AGENTS.md`, `SUBMITTING.md`, current files and the checks run in this Phase 1. It does not claim external or learner-owned evidence.

## Submission requirements repeated across Steps 11–20

| Requirement | Status for Steps 11–20 | Evidence / remaining work |
| --- | --- | --- |
| Code lives in the matching step folder | Present locally | This checkout contains each step implementation. The latest two existing commits are preserved; this phase made no commits. |
| Code is pushed to the learner's fork | Not done | The branch was already two commits ahead of `origin/main` before Phase 1. Push is a separate user task after review. |
| No secrets committed | No `.dev.vars` file appears in the current Git status | Example files use placeholders. Review source values before publishing; never add real credentials. |
| Live `/mcp` URL and deployment | Not evidenced for Steps 11–21 | Steps 11–14 now say pending deployment. Steps 16 and 18–21 explicitly say no deployment; Step 15 says its flow is only an example. |
| Tenant isolation | Implemented in the inherited application code; not uniformly re-verified this phase | Step 21 now has inventory-specific RLS tests, but they need Postgres to run. Existing tests from Steps 7/16 cover earlier sales data and do not prove every later feature. |
| Claude and ChatGPT acceptance | Not evidenced | No client sessions or client support results were recorded in this phase. |
| Required `claude.png` and `chatgpt.png` screenshots | Missing for Steps 11–21 | Must be captured from real client sessions and reviewed for private information. |
| NOTES live URL and personal reflection | Incomplete | Steps 11–14 have honest URL and reflection placeholders. Other step notes also have missing URLs or reflection lines. Learner must write personal reflections. |
| Milestone defence, tags and form submission | Not done | Required defence links for 15, 18 and 21 are absent; no `step-NN-done` tags exist; submission form has not been changed. |

## Step-by-step implementation status

| Step | Local implementation / README-specific checks | Current status |
| --- | --- | --- |
| 11 Durable Objects | Per-company/per-user object naming, saved draft/rate-limit code and tests exist. | Code present. Step 11 notes added with unverified deployment and reflection explicitly pending. Client screenshots, live URL and submission tag remain absent. |
| 12 Queues | Order CSV import, tenant envelope, consumer authorization and failure handling code/tests exist. | Code present. Step 12 notes added; queue authority-removal scenario, database tests, clients, screenshots and deployment still need observed verification. |
| 13 Workflows | Report workflow and tenant-context code/tests exist. | Code present. Step 13 notes added; approval/demotion scenario, live clients, screenshots and deployment still need verification. |
| 14 Tasks | Task extension code and fallback tools exist. | Code present. Step 14 notes added; cross-company task-ID and revoked-authority tests, client support results, screenshots and deployment still need verification. |
| 15 Events | Event protocol, subscriptions, tenant-scoped persistence and queue/webhook components are present. | Implementation exists; notes call the flow an example, not deployment evidence. Required milestone defence, screenshots, client support status and live URL are missing. |
| 16 Security hardening | Threat model, confirmation helpers, authorization and attack-test files are present. | Notes report earlier focused tests, but no production or cross-client evidence exists. Re-run the full database and Workers suites before claiming current verification; screenshots and reflections are missing. |
| 17 Testing and observability | Architecture rules, CI, eval targets and structured logging/tracing scaffolding are present. | Notes say automated model evals were not run. Manual client results, passing CI evidence, screenshots and learner reflection are missing. |
| 18 Deploy and test | Staging/production configuration, release checklist and CI workflow templates are present. | `NOTES.md` identifies placeholders and says no deploy or CI run occurred. Real resources, tests on staging, defence, client screenshots and URL are missing. |
| 19 Generative UI dashboard | Dashboard intents, widgets and 20 prompt expectations are present. | Its notes report 3 focused intent tests and widget build passed, but TypeScript typecheck failed in the recorded environment. No live client results, screenshots, URL or personal reflection. |
| 20 Billing and distribution | Plan gate, metering, Stripe test-mode checkout/webhook code and distribution pack are present. | Notes explicitly say no checkout, deployment, Neon-backed test or screenshots were performed. Stripe test account actions, billing integration tests, client screenshots, URL and reflection are missing. |

## Step 21 capstone: Core checklist

| Core requirement | Status | Evidence / remaining work |
| --- | --- | --- |
| Inventory MCP server and tools | Local implementation present | Tools cover inventory search, stock KPIs, suppliers, stock adjustment and draft purchase-order create/list. Authenticated Worker, deployment, and remote `/mcp` acceptance remain unverified. |
| Sign-in, companies and roles | Inherited implementation present | Better Auth/D1 and current membership resolution remain in the Worker. Real D1 setup and sign-in in both clients are not done. |
| Tenant isolation | Local controls and test added | `0012_inventory.sql` forces RLS and seeds two companies; inventory queries use caller company context and explicit company filters. New DB tests check all six inventory tables and cross-company writes, but four tests were skipped because local Postgres was unavailable. |
| Normalized inventory data | Local schema present | Products, stock, suppliers, movements, purchase orders and line items are separate tables with composite tenant keys/FKs. Migration not applied to an actual account; legacy sales migrations still run before it and should be separated before production. |
| Four MCP App screens | Local widgets present; build unverified | Stock table, active draft reorder form, purchase-order card and KPI screen are registered. The reorder form calls standard MCP tools; widget bundling was blocked by the sandbox's esbuild filesystem restriction. |
| Security and threat model | Local documentation and tests present | Added `SECURITY.md`, member denial and hostile-reason parameterization tests. Real-Postgres RLS tests were skipped; no client attack/injection screenshots exist. |
| Tests, evals and observability | Partially present | Six inventory unit tests pass; four database tests skip without Postgres. Added 25 expected intent cases and safe JSON request trace logs. No model/client eval results exist; Workers-pool tests could not start under this environment's esbuild/workerd restriction. |
| Staging, production, CI/CD and rollback | Partially present | Added a CI workflow for Node 24, Postgres, typecheck, widget build and test suites; it has not run on GitHub. No staging/production release workflow, actual resources, rollback drill or deployment exists. |
| Price and client acceptance | Blocked on client/cost evidence | `CLIENT.md` remains a discovery template. No client interview, proposal approval, demo feedback, acceptance results or measured infrastructure costs exist. |
| At least two Extras | Not selected | The README lists candidate use cases, but this project has no client confirmation or approved budget. No extras are claimed; selecting them without discovery would invent a requirement. This remains a capstone submission blocker. |
| Handover, demo and personal evidence | Partially prepared | Added architecture diagram, local setup steps and an explicitly unrecorded demo plan to `NOTES.md`. Actual live URL, demo/defence videos, client acceptance, screenshots, real price and personal reflection remain the learner's work. |

## Checks run in Phase 1

- Step 21 `npm run typecheck`: **passed** (exit 0). Wrangler printed a log-file permission warning but generated bindings and TypeScript checking completed.
- Step 21 focused Node tests (`inventory-tools.node.test.ts`, `inventory-rls.node.test.ts`): **6 passed, 4 skipped**. The four skipped tests require local PostgreSQL; connection to `127.0.0.1:55432` was refused.
- Step 21 `npm run build:widgets`: **blocked in this environment**. esbuild could not read an ancestor directory outside the permitted workspace and could not resolve its widget entry point. No build pass is claimed.
- Step 21 `npm run test:workers`: **blocked in this environment**. Cloudflare Vitest could not statically analyze the Worker under the same esbuild filesystem restriction; workerd workers ended with `write EOF`.
- Official `npm run typecheck` runs (Wrangler type generation followed by `tsc`): Steps 11, 12, 13, 14, 15, 16, 17, 18 and 20 **passed**. Step 19 could not complete because Wrangler runtime type generation ended with `write EOF` in this environment. Steps 13–15 initially surfaced real source issues; this phase fixed the missing workflow type import, order batch-size exports and invalid const assertion, and event-name typing. Their typechecks now pass.
- An earlier direct `tsc` attempt without Wrangler type generation produced Cloudflare global-type errors. Those are not valid project typecheck results and are excluded above.

## External blockers and learner-owned evidence

1. Add Cloudflare/Neon resources and secrets locally; do not paste credentials into chat or Git.
2. Start a disposable Postgres instance and run the complete database/cross-tenant suites, including Step 21's four RLS tests.
3. Resolve the local widget-build restriction on the learner's machine or CI, then get a green Step 21 CI run.
4. Decide extras only after a real client/classmate confirms requirements and acceptable cost; then implement at least two or record the client's reason for deferring.
5. Deploy and test the relevant milestones in Claude and ChatGPT; record real URLs, results and support limitations.
6. Capture screenshots; record defences for Steps 15 and 18 and Step 21, and a separate capstone demo.
7. Complete CLIENT.md, actual monthly price/cost basis, required reading response and personal reflections; then create tags and submit.
