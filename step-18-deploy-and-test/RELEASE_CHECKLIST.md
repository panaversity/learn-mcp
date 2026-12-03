# Release checklist

Follow this before every production release, in order. See `NOTES.md` for what's real in this
course's own environment (staging is deployed; production is code-only pending a free Hyperdrive
slot — most of this checklist is written and verified against staging as a result).

## Before releasing

- [ ] `npm test` passes locally and in CI (`.github/workflows/step-18-deploy.yml`'s `test` job).
- [ ] The automated eval set (`npm run evals`) passes against staging at or above
      `EVAL_MIN_PASS_RATE` (0.9 in CI) — this is the pipeline's real release gate, not just a
      suggestion: a failing eval run fails the `eval-staging` job, which blocks `deploy-production`
      from ever being offered for approval.
- [ ] The cross-tenant test suite (`test/tenancy.test.ts`) passes against staging, not just
      locally — a tenant-isolation bug that only shows up against the real deployed infrastructure
      (RLS, Hyperdrive routing) is exactly what this step's own checklist calls out as a release
      blocker.
- [ ] At least a spot check of `CROSS_CLIENT_TEST_PLAN.md` against staging in both target clients
      since the last release, for anything the change actually touches.
- [ ] No secret, connection string or API key appears in the diff being released
      (`scripts/check-secrets.sh`, part of `npm test`).

## Releasing

- [ ] Merge to `main` — CI deploys to staging automatically (`deploy-staging` job).
- [ ] Wait for `eval-staging` to pass.
- [ ] Approve the `production` environment's deployment request in GitHub (requires a required
      reviewer configured on that environment - see `NOTES.md`'s "CI/CD: what's real" section for
      the one-time repo setting this needs).
- [ ] Note the Worker Version ID Cloudflare prints for the production deploy (`wrangler versions
      list --env production`) somewhere you can find it later — this is what you roll back to.

## After releasing

- [ ] Watch Workers Logs for `event: "tool_call", outcome: "error"` lines in the few minutes after
      the release (see `OBSERVABILITY.md` for exactly what to filter on).
- [ ] Check the dashboard's Traces tab for any new, unusually slow `neon.query`/`queue.send`/
      `workflow.create` spans (see `OBSERVABILITY.md`).
- [ ] Check Metrics for an error-rate or CPU-time spike against the pre-release baseline.

## Rolling back

Proven for real against staging in this step's own build (see `NOTES.md` for the actual version
IDs and commands used):

```bash
npx wrangler versions list --env production
npx wrangler rollback <previous-version-id> --env production -m "Rolling back: <reason>"
```

- [ ] Confirm the rollback's warning text before confirming: it replaces 100% of traffic
      immediately, and does **not** roll back any bound resource (D1, KV, Durable Object state) —
      only the Worker's code and config. A release that also changed stored data (a migration, a
      KV schema change) needs its own, separate undo plan; a pure code rollback does not undo that.
- [ ] After rolling back, re-run the "after releasing" checks above against the rolled-back
      version.

## Versioning and changelog

This course's own convention is one git commit per real change with a descriptive message (see
every step's own commits) and a tag per finished step (`step-NN-done`) — there is no separate
semantic-version number or changelog file for this server, since each step's own git history on
`main` already is the changelog. A production release's version is simply "whatever `main` was
at deploy time," identified by its Cloudflare Worker Version ID (printed by `wrangler deploy` and
listed by `wrangler versions list`), not a hand-maintained version string.
