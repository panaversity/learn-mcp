# Release checklist

Run this for every production release of `learn-mcp-step-20-production`.
Production: `https://learn-mcp-step-20-production.bashartc14.workers.dev/mcp`

## 1. Versioning

- [ ] Bump the version in `package.json` (semver: breaking tool or output change = major, new tool or behaviour = minor, fix = patch) and note it in `CHANGELOG.md`.
- [ ] Deploy with a tag and a message, so the Worker version itself carries the release name:
      `npx cf deploy --mode production --secrets-file <secrets file> --tag vX.Y.Z --message "What changed"`
- [ ] Check the version list and write the new version ID in `NOTES.md`:
      `npx cf workers versions list --worker learn-mcp-step-20-production`
- [ ] Tag the commit in GitHub Desktop too (`vX.Y.Z`, and `step-20-done` for submission).

## 2. Changelog

- [ ] `CHANGELOG.md` has an entry for this version, newest first:
  - Added: new tools, widgets, bindings.
  - Changed: renamed tools or fields, new required arguments, auth or scope changes.
  - Fixed: bugs.
  - Security: anything touching tokens, RLS, secrets or confirmations.
- [ ] Tool renames or output-field changes are called out as breaking, because saved prompts and client code depend on them. Keep the old field for one release where you can.

## 3. Before the release (staging)

- [ ] `npm run typecheck`, `npm test`, `npm run test:db` and `bash scripts/check-architecture.sh` pass.
- [ ] D1 migrations applied (`npx cf d1 migrations apply <DB_ID> --remote`), Neon migrations applied (expand first, contract later).
- [ ] Deploy to staging: `npm run deploy:staging`, then smoke test: list tools and one read call on `/mcp`.
- [ ] Automated evals against staging: `npm run evals` with `EVAL_MIN_PASS_RATE=0.85`, `EVAL_MCP_URL` and `EVAL_MCP_TOKEN`, and the pass rate is not below the last release's (`evals/results.md`).
- [ ] Manual cross-client plan (`TEST_PLAN.md`) passes in claude.ai, Claude Desktop and ChatGPT, or every fallback is recorded.

## 4. Gradual rollout

- [ ] Deploy the new version (upload only, or a 100% deploy if it is the first).
- [ ] Split traffic old/new while you watch:
      `npx cf workers deployments create --worker learn-mcp-step-20-production --strategy percentage --versions '[{\"version_id\":\"<OLD>\",\"percentage\":90},{\"version_id\":\"<NEW>\",\"percentage\":10}]'`
      (Windows PowerShell: single-quote the JSON and escape its inner double quotes with `\`, or pass a file with `--versions @versions.json`.)
- [ ] After 10-30 clean minutes, raise to 100%:
      `... --versions '[{\"version_id\":\"<NEW>\",\"percentage\":100}]'`
- [ ] Check the active deployment:
      `npx cf workers deployments list --worker learn-mcp-step-20-production`

## 5. Rollback (practise this once)

- [ ] Find the last good version ID: `npx cf workers versions list --worker learn-mcp-step-20-production`.
- [ ] Send all traffic back to it:
      `npx cf workers deployments create --worker learn-mcp-step-20-production --strategy percentage --versions '[{\"version_id\":\"<LAST GOOD>\",\"percentage\":100}]'`
- [ ] Keep the database backward compatible (expand -> deploy -> contract), so rolling back the code never needs a database rollback.
- [ ] Smoke test after the rollback: `/sign-in` returns 200 and `/mcp` returns the 401 OAuth challenge, then one real tool call in Claude.
- [ ] Note in `NOTES.md` why you rolled back.

**Practice rollback (2026-12-23):** two identical versions were deployed (v1 `6a37371e…`, v2 `f3f14407…`), traffic was moved to 90/10 (deployment `014f7e74`), then rolled back to v1 at 100% (deployment `e8172ed8`). `/sign-in` returned 200 and `/mcp` the 401 challenge afterwards.

## 6. After the release: watch the logs and traces

Workers Logs and traces are already on for this Worker (`observability` in `cloudflare.config.ts`); where to look is in `OBSERVABILITY.md`.

- [ ] **Errors:** no new 5xx, and no `tool_error` in the structured `tool_call` logs beyond the known refusals.
- [ ] **Auth:** no spike in 401/403 or sign-in failures (a wrong `BETTER_AUTH_URL` or secret shows up here).
- [ ] **Latency:** tool-call p95 from the `mcp.tools/call` spans, and slow `db.transaction` spans.
- [ ] **Database:** Hyperdrive/Neon connection errors, D1 errors, query-guard refusals.
- [ ] **Background work:** queue backlog, retries and dead-letter depth for both queues; Workflow runs failing; Durable Object errors.
- [ ] **Evals:** the pass rate against production or staging (`evals/results.md`) did not drop.
- [ ] **Smoke test:** `list_orders` and one widget in Claude, one tool in ChatGPT.

## 7. Close the release

- [ ] `NOTES.md` has the deployed version ID, the URL, what was tested and any fallback.
- [ ] Screenshots (`claude.png`, `chatgpt.png`) are committed and private data is cropped out.
- [ ] The release commit is pushed in GitHub Desktop with its tag; the submission form is updated if this is the last step.
