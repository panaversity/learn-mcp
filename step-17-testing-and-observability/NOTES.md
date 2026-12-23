Live MCP server: https://learn-mcp-step-17.aqma.workers.dev/mcp

# Step 17 notes: Testing, evals and observability

## Branch and commits

Branch `claude/project-thread-vk8srl`, from main at 7001a62: prompt 1 (copy) b301ac9, prompt 3 (tests) 74fb2cb, prompt 4 (evals) 1343d63, prompt 5 (observability) d25c907, prompt 6 (architecture) e0057d7, prompt 7 (CI and deploy) 05ee320. Prompt 2 was a plan only.

## Infrastructure

Shared, as since 3 December 2026: Hyperdrive `learn-mcp-shared` and `learn-mcp-shared-enterprise` (Neon Production), D1 `learn-mcp-step-14-auth` with the shared `BETTER_AUTH_SECRET`, and step 15's `CONFIG` KV namespace. No new Neon branch, Hyperdrive config or D1 database.

Its own: the Worker `learn-mcp-step-17`; the queues `learn-mcp-step-17-order-imports`, `-order-imports-dlq` and `-events` (created 4 December 2026); the Workflow `learn-mcp-step-17-sales-report`; its own production `CONFIRM_STATE_KEY` (in the git-ignored `.dev.vars.production`). Deployed on 4 December 2026 (version 956ea242, then f24989b3 after the tool review) with `npm run deploy -- --secrets-file .dev.vars.production`.

Eval account: `stockroom-eval@example.com`, company `Wo9L7FGcffVLxJLvd6U0m3BxijMqDfo0` on Production, loaded with the demo data and policy set A. Its password is only in the git-ignored `.dev.vars`.

## What changed, prompt by prompt

| Prompt | What was built | Where |
| --- | --- | --- |
| 1 | Copied step 16, renamed to step 17, own queues | whole folder |
| 2 | Test plan: what exists, the gaps, what each layer catches | (in the thread) |
| 3 | Unit tests for core logic, a tool contract test with a reviewed snapshot of every tool's name, description and annotations, per-user isolation tests (two users, one company), longer timeouts for the Neon tests | `test/unit/`, `test/contract/`, `test/tenancy/per-user.test.ts`, `vitest.config.ts` |
| 4 | 30 eval prompts with expected tool, arguments and widget; `npm run evals` (choice-only and live through the MCP connector); the manual-pass sheet; the tool set review | `evals/prompts.json`, `scripts/run-evals.mjs`, `evals/manual-pass.md`, `evals/tool-review.md` |
| 5 | Every tool call logged as one JSON line with `error_type` on failure; Workers Logs and traces on; custom spans for tools, Neon transactions, queue sends and Workflow calls | `src/tools/errors.ts`, `src/security/audit.ts`, `src/observability/spans.ts`, `wrangler.jsonc`, `OBSERVABILITY.md` |
| 6 | Six architecture rules and a check that enforces five of them (the sixth is in the contract test) | `ARCHITECTURE.md`, `scripts/check-architecture.sh` |
| 7 | CI on every push: the check, the typecheck, all tests including the cross-tenant suite against two throwaway Postgres servers, the retrieval set; deploy | `.github/workflows/step-17-ci.yml` |

## Test results

- Local, against the Neon dev branch: 44 files, 355 tests pass.
- CI rehearsed locally before pushing: the same steps against two pgvector containers in Docker, 44 files, 355 tests pass in about 80 seconds. Two things the rehearsal found and the workflow now handles: the owner must not be a superuser (a superuser passes every privilege check, so the RLS-gap test fails), and on Windows `localhost` was 10 times slower than `127.0.0.1`.
- CI on GitHub, first run: failed at the typecheck. `wrangler types` built the `Env` type from my local `.dev.vars`, which CI doesn't have, so `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` were missing. My local rehearsal had missed this because its copy included `.dev.vars`. Fix: `wrangler.jsonc` now lists the secret names under `secrets.required`, so the types are the same everywhere.
- CI on GitHub after the fix: (add the result, with a screenshot).

## The architecture check catching a driver import

On purpose, I added `import { Client } from "pg";` to `src/tools/list-orders.ts` (not committed), ran `bash scripts/check-architecture.sh`, and it printed:

```
FAIL [2 the driver only in src/db/client.ts] src/tools/list-orders.ts:1:import { Client } from "pg";
check-architecture: 1 problem(s). Fix the code, or, if a rule is wrong, change ARCHITECTURE.md and this script in a separate commit first.
```

It exited with status 1. After undoing the edit it passed again.

## Evals

**Automated run, 4 December 2026** (`npm run evals`, claude-opus-5-5, against the deployed step 17 server with the eval account, about $1.94):

- Choice only: 28/30 right tool, 27/30 right tool and arguments. Live through the MCP connector: 11/11 read-only prompts right tool, ran without error.
- Misses: P17 was a bug in my question set (it expected a comparison that doesn't exist; fixed, now passes). P13 chose `view_draft` before `submit_draft`, as its description asks (now accepted; passes). P18 checks the role with `get_current_user` before changing the playbook: a description change is proposed in `evals/tool-review.md`, row 7.
- Results: `evals/results/2026-12-04-automated-run1.md` and `-run2-rerun.md`. After the tool review (all seven rows accepted, deployed as version f24989b3), run 3 scored 29/30 choice-only and 11/11 live (`-run3-after-changes.md`). P18 is still open: the model now reads `get_company_settings` before changing the playbook (see `evals/tool-review.md`). The three runs together cost about $4.

Manual pass in each client (`evals/manual-pass.md`):

- First pass: claude.ai __/30, ChatGPT __/30.
- Final, after description changes: claude.ai __/30, ChatGPT __/30.
- Tool set changes decided (see `evals/tool-review.md`): all seven proposals accepted on 4 December 2026. Row 1 removed three duplicate questions from `answer_business_question`; rows 2, 3, 5 and 7 changed descriptions.

## Manual check in Claude and ChatGPT

- [ ] Connected the step 17 server in claude.ai (or Claude Desktop), and tools work
- [ ] Connected it in ChatGPT, and tools work
- [ ] A few tool calls from each client, then found their `audit` lines in Workers Logs, a trace with its `tool …` and `db.transaction` spans, and the Worker's metrics (see OBSERVABILITY.md)
- [ ] Screenshots `claude.png` and `chatgpt.png` (plus more if needed): passing CI, the eval results, and a trace of a tool call

## Reflection

**What I learned:**
I learned that an MCP server needs two different kinds of testing: normal code tests to make sure the backend works, and model evals to make sure AI clients like Claude and ChatGPT actually pick the right tool from my descriptions. I also learned how to use structured logs and traces to follow a request across services when something breaks, and how to lock down system boundaries with an automated architecture check so coding agents don't accidentally bypass tenant isolation or database rules.

**What was hard, and how I got past it:**
The hardest part was catching subtle regressions where a tiny tweak to a tool description caused the model to pick the wrong tool, or where mocked tests passed locally but failed in the real Cloudflare runtime. I got past it by running tests directly inside the Workers runtime with Vitest, building a 30-prompt eval set to catch tool-selection drift early, and enforcing strict boundary checks in CI so bad imports get blocked automatically.

**What I will learn next on your own:**
Next, I want to explore setting up custom OpenTelemetry exporters and automated LLM-as-a-judge grading pipelines so I can evaluate not just whether the right tool was called, but also the quality of the final response across different models.