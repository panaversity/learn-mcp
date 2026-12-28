# RELEASE.md: release checklist for learn-mcp-step-18

Step 18, prompt 6. Follow it for every production release. CI does the mechanical parts (`.github/workflows/step-18-ci.yml`); this list is what a person checks around them. Environments and secrets are in DEPLOYMENT.md, the client checks in TEST-PLAN.md, and where to look in production in OBSERVABILITY.md.

## 1. Before the merge

- [ ] **Version.** Bump the server version in `src/server.ts` (the `McpServer` `version`, which every client sees in `server/discover`) and in `package.json`. Semantic versioning: patch (0.18.1) for a fix, minor (0.19.0) for a new tool or field, major for a change that breaks callers.
- [ ] **Changelog.** Add an entry at the top of `CHANGELOG.md`: what changed, for whom, and any action a client must take (reconnect, a renamed field).
- [ ] **Breaking changes.** None without a transition: keep an old field or tool alongside the new one for at least one release, mark it deprecated in its description, and say so in the changelog.
- [ ] **Database.** A Neon migration must be backward compatible (add, don't rename or drop), because the running version and steps 04 to 17 read the same Production branch. Run it on dev (`npm run db:migrate:all`) before the merge and on Production (`npm run db:migrate:all:production`) before the production deploy. Dropping the old column is a later, separate release.
- [ ] **Bindings.** A new binding goes in the top level (production) **and** in `env.staging`; `npm run deploy:check` shows both lists.
- [ ] **Durable Object migration?** A new `migrations` tag can't be released gradually or rolled back past (see section 4). If there is one, plan a 100% release and a fix-forward instead of a rollback.
- [ ] CI is green on the pull request (architecture check, typecheck, tests including the cross-tenant suite, retrieval set).

## 2. Staging (automatic after the merge)

- [ ] `deploy-staging` passed: staging runs the merged commit.
- [ ] `eval-staging` passed the gate (`evals/gate.json`). Open its `eval-staging-<sha>` artifact and read any FAIL row, even when the gate passed.
- [ ] Run TEST-PLAN.md on staging, in claude.ai, Claude Desktop and ChatGPT, for whatever this release touched, plus the ★ smoke rows.
- [ ] Note the current production version id, so a rollback target is ready: `npx wrangler deployments list` (from `step-18-deploy-and-test`).

## 3. Production release

Either the normal path, or a gradual one for a risky change.

**Normal:** approve `deploy-production` in GitHub (**Actions › the run › Review deployments › production › Approve and deploy**). The new version takes 100% of traffic.

**Gradual (a risky change, no Durable Object migration):** upload without sending traffic, then move traffic in steps.

```powershell
npx wrangler versions upload --message "0.18.1 <what changed>"
```

```powershell
npx wrangler versions deploy <new-version-id>@10% <current-version-id>@90% -y
```

Watch section 5 for 15 minutes, then 50%, then 100% (`<new-version-id>@100%`). Requests from one client may hit either version during the rollout, so both versions must work with the same database and the same tokens.

## 4. Rollback

When a release breaks something (a tool failing, wrong data, error rate up), **roll back first, then fix forward through the pipeline**:

```powershell
npx wrangler rollback <previous-version-id> --message "rollback: <what broke>"
```

- [ ] Check it took: `npx wrangler deployments list` shows the old version at 100%, and `server/discover` (or `get_current_user` in Claude) reports the old server version.
- [ ] Rerun the ★ smoke rows of TEST-PLAN.md on production.
- [ ] Write what happened in the changelog under the broken version.

What a rollback does **not** undo:
- **Data.** Neon and D1 rows, KV values, queue messages and Workflow runs written by the bad version stay. That is why migrations are backward compatible: the old code must still run on the new schema.
- **Secrets.** They belong to the Worker, not the version; a rotated secret stays rotated.
- **Durable Object migrations.** Cloudflare refuses a rollback to a version before a Durable Object migration. Fix forward instead.
- **Clients' cached tool lists.** If a tool was added and is now gone, a client may still offer it until it lists tools again; the server answers with a clear "unknown tool".

See [Cloudflare: rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) and [gradual deployments](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/).

## 5. After the release: what to watch (the first hour)

From OBSERVABILITY.md. Compare with the hour before the release.

- [ ] **Errors:** Workers & Pages › learn-mcp-step-18 › Metrics: error rate and 5xx. Any rise is a rollback question.
- [ ] **Tool failures:** Workers Logs, filter `event = "audit"` and `outcome = "failed"`, grouped by `tool`. A tool that never failed before is the signal.
- [ ] **Slow tools:** the audit lines' `duration_ms` per tool, and traces for the slowest requests (where the time went: Neon, Workers AI, a queue send).
- [ ] **Sign-in:** 401s on `/mcp` and errors on `/api/auth/*` (a URL or secret mistake shows here first).
- [ ] **Background work:** queue backlog and dead-letter queue for `learn-mcp-step-18-order-imports`, failed Workflow runs of `learn-mcp-step-18-sales-report`.
- [ ] **Tenant isolation:** no row-level security errors (`new row violates row-level security policy`) or unexpected "not found" spikes in the logs.
- [ ] Live, while you reproduce something: `npx wrangler tail learn-mcp-step-18 --format json`.

If any of these is clearly worse: section 4, now. If it is unclear: hold the gradual rollout where it is and look closer.

## Practice rollback log

| Date | From version | To version | How I checked | Time it took |
| --- | --- | --- | --- | --- |
| 2026-12-04 | 96bb29ae (practice release, same code) | 43cff9ce (0.18.0) | `wrangler deployments list` shows 43cff9ce at 100%; `/.well-known/oauth-protected-resource/mcp` answers 200 and `/mcp` answers 401 without a token | 6 seconds |
