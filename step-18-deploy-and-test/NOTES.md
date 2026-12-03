# Step 18 notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## Scope decided with the student up front

- **No custom domain.** No real domain was available, so staging and production both use
  `workers.dev` subdomains, same as every earlier step. Documented as a deliberate scope
  decision, not an oversight.
- **Staging + production only, no separate "dev" environment.** Local `wrangler dev`/`npm test`
  (the base, undeployed config in `wrangler.jsonc`) already serves that role.

## Environments: real, and confirmed against the actual docs, not assumed

`wrangler.jsonc` now has `env.staging` and `env.production` blocks, each a fully separate deployed
Worker with its own name, Neon branch, pair of Hyperdrive configs, KV namespace and queues.
Before writing these, a fresh read of
[developers.cloudflare.com/workers/wrangler/configuration/](https://developers.cloudflare.com/workers/wrangler/configuration/)
confirmed the actual inheritance rule: bindings (`vars`, `d1_databases`, `hyperdrive`,
`kv_namespaces`, `queues`, `durable_objects`, `workflows`, among others) are **not** inherited from
the top-level config into an `env` block and must be restated in full; only non-binding keys like
`name`, `main`, `compatibility_date` and `migrations` inherit automatically. Every binding in both
env blocks is restated for exactly that reason. Verified for real with
`wrangler deploy --env staging --dry-run` and `--env production --dry-run`: each resolved its own,
non-overlapping set of bindings with nothing leaking from the other or from the base config.

Three new Neon branches: `step-18` (from `step-17`, for local dev only — never deployed),
`step-18-staging` and `step-18-production` (both children of `step-18`, never siblings of each
other's data).

## Staging: fully deployed and real

- Deployed to `https://learn-mcp-step-18-staging.maryamfaizan-mcp.workers.dev`
  (`wrangler deploy --env staging`), with real Hyperdrive ids
  (`34737ef777294a2f8c08a6cb43fc99aa`/`8cd3156ef1bd415db01bef78a77e7d23`) and KV id
  (`80fa666b3ce6439f8ce301c9891f6647`), both secrets set.
- **A real practice rollback was done against it**, both directions, using the exact commands
  `RELEASE_CHECKLIST.md` documents:
  `wrangler rollback f0c32c5f-4ced-4818-910d-10c0936966bf --env staging` (back to the first
  version, before secrets were even set) and then
  `wrangler rollback c0a430c5-a061-490d-9f15-f68744954340 --env staging` (forward again to the
  current one). Both succeeded and Cloudflare's own rollback warning text (replaces 100% of
  traffic immediately; does not roll back bound resources) was read and is quoted in
  `RELEASE_CHECKLIST.md`.
- **Server health confirmed directly** (`curl`, not a client): the unauthenticated `/mcp` endpoint
  returns the correct `401` with a `WWW-Authenticate: Bearer resource_metadata=...` challenge
  pointing at the right URL; `/.well-known/oauth-protected-resource/mcp` reports the correct
  `resource` and `authorization_servers`; `/api/auth/.well-known/oauth-authorization-server`
  reports a consistent issuer and endpoints; `/api/auth/jwks` returns a real signing key (proving
  `BETTER_AUTH_SECRET` correctly decrypted the stored key — a mismatch here, the exact failure
  mode step 5's own history warns about, would have broken this).
- **A live connector test from this session hit "Authorization with learn-mcp-step-18 failed"**
  on the first attempt. Every server-side check above came back clean afterward, so this was not
  chased further — most likely a transient client-side issue on the first connection attempt, not
  a real server bug, but **not re-confirmed working end to end through an actual client** in this
  session (the student asked to skip re-testing it for now). If this recurs, re-check it before
  trusting the rest of this document's claims about staging.

## Production: real code, not deployed

Cloudflare's Hyperdrive account limit (10 configs) was already at 8 with real, live earlier steps
(14 through 17, all still intact and gradeable) before this step started, and staging's own 2
configs brought it to the hard limit. Freeing 2 more for production would mean retiring one of
those earlier steps' real database connections — not dead weight like the step-10/11/12
precedent earlier in this course, where the Neon branches behind those configs had already been
deleted in an unrelated incident. The student chose to leave production code-only rather than
retire a real, graded step. `env.production` in `wrangler.jsonc` is correct, dry-run-verified
configuration with placeholder ids (`REPLACE_WITH_STEP18_PRODUCTION_*`); `.github/workflows/
step-18-deploy.yml`'s `deploy-production` job would fail on a real run until those are replaced
with real ids from two freed (or newly available) Hyperdrive slots.

## CI/CD: what's real, what still needs a one-time repo setting

`.github/workflows/step-18-deploy.yml` has four jobs: `test` (every push/PR, same pattern as
step 17's workflow), `deploy-staging` (push to `main` only), `eval-staging` (runs step 17's eval
set against the just-deployed staging server, gated by a new `EVAL_MIN_PASS_RATE` check added to
`db/run-evals.ts` in this step — it now exits non-zero below the threshold, which it didn't
before), and `deploy-production` (behind a GitHub `environment: production`).

**Not done in this session** (none of these are things a session can do without repo-owner
access to GitHub's web settings):
- The `production` GitHub Environment needs required reviewers configured
  (Settings → Environments → production → "Required reviewers") for the approval gate to actually
  block anything — without that one-time setting, a protected environment with no reviewers
  deploys immediately, same as no protection at all.
- Repository secrets: `CLOUDFLARE_API_TOKEN`, `ANTHROPIC_API_KEY`, and the `STEP18_*` secrets
  `step-18-deploy.yml`'s `test` job reads (same naming pattern as step 17's `STEP17_*` secrets).
- This pipeline has consequently **never actually run** past the `test` job in this session — its
  YAML is valid and its logic was reasoned through carefully, but "the staging auto-deploy and
  eval gate actually work in real CI" is not something this session observed happen.

## Cross-client testing

`CROSS_CLIENT_TEST_PLAN.md` is written as a real, runnable checklist, but **running it was
skipped this session** at the student's request (the live connector test above hit an error and
the student chose to move on rather than debug it further right now). ChatGPT testing remains
deferred per this course's standing policy from step 14 onward (one batch pass across every step,
at the end) — step 18 is the natural point that pass is due, but it has not happened yet.

## Still pending for this step

- Re-confirm the staging connector actually works end to end through a real client (the one
  attempt this session saw failed; the server-side diagnosis found nothing wrong, but that's not
  the same as a passing live test).
- Run `CROSS_CLIENT_TEST_PLAN.md` for real, in both claude.ai/Claude Desktop and ChatGPT.
- The deferred, end-of-course ChatGPT batch pass across every step — due now, not yet started.
- Production: either free two Hyperdrive slots (by retiring a real earlier step, a decision only
  the student should make) or accept it as permanently code-only for this course's purposes, then
  wire in the real ids and deploy.
- GitHub repo settings: the `production` environment's required reviewers, and every secret
  `step-18-deploy.yml` reads.
- Tagging and pushing `step-18-done`.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
