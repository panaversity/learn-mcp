# Release checklist and rollback

How a change gets from your laptop to a customer's Claude or ChatGPT, safely.
Five minutes of this before a deploy is cheaper than an hour of it afterwards.

## 1. What "released" means here

| Thing | Where it lives | Bumped by |
| --- | --- | --- |
| Code | a Cloudflare Worker **version** | every `wrangler deploy` / `wrangler versions upload` |
| The version customers use | a **deployment** (percentages per version) | `wrangler versions deploy` |
| Release number | `version` in `package.json` (semver) and the git tag | you, by hand |
| What changed | `CHANGELOG.md` in this folder | you, by hand |
| Database shape | `db/migrations/*.sql` and `migrations/*.sql` | new file, never edited |
| Secrets | `wrangler secret put`, per environment | you, by hand |

A Worker deploy is atomic: the new version takes over when it is published. A
Neon migration is **not** part of that, so database changes ship first and must
work with the previous release of the code (§4).

## 2. Before you deploy (production)

- [ ] `git status` is clean and you are on `main`, synced with your fork
- [ ] `npm ci && npm test` passes locally (typecheck runs inside it)
- [ ] `npm run eval:retrieval` passes (the retrieval question set)
- [ ] The cross-tenant suite in `test/tenant-isolation.test.ts` passes
- [ ] The evals against **staging** are at or above the bar (`npm run eval:gate`)
- [ ] Every new or changed tool has: a tight input schema, annotations, a short text summary and structured content
- [ ] No secret, connection string or account id is in the diff (`git diff | grep -i -E 'secret|password|postgres://'`)
- [ ] The migration (if any) is additive and already applied to staging
- [ ] `CHANGELOG.md` has one line for this release and `package.json` has the new version

## 3. Release steps

1. **Tag the release in git** (GitHub Desktop: History → right-click the commit → **Create Tag…**; or `git tag v18.0.1`). Push the tag with your branch.
2. **Deploy staging and test it:**

   ```bash
   npm run deploy:staging
   curl -s https://learn-mcp-step-18-staging.taha12ok-mcp.workers.dev/version
   ```

   Then run §2–§4 of [`TEST-PLAN.md`](./TEST-PLAN.md) against staging.
3. **Check the eval gate:**

   ```bash
   MCP_SERVER_URL=https://learn-mcp-step-18-staging.taha12ok-mcp.workers.dev/mcp \
   MCP_AUTH_TOKEN=... ANTHROPIC_API_KEY=... npm run evals
   npm run eval:gate
   ```
4. **Upload the production version without serving it yet:**

   ```bash
   npm run versions:upload        # prints a Version ID
   ```

5. **Roll it out gradually.** Start with a small slice of traffic so a broken
   release reaches few users:

   ```bash
   npx wrangler versions deploy <version-id>@10% --yes
   ```

   Watch the logs and metrics (§5). If it looks healthy, raise it:

   ```bash
   npx wrangler versions deploy <version-id>@100% --yes
   ```

   `npm run deploy` (plain `wrangler deploy`) also publishes 100% at once; use it
   when you are ready for that, and never on a Friday afternoon.

6. **Verify production:**

   ```bash
   curl -s https://learn-mcp-step-18.taha12ok-mcp.workers.dev/version
   ```

   The version id must be the one you just deployed, and `"environment"` must be
   `"production"`. Then run the short production pass of the test plan.

## 4. When the change includes a database migration

1. Apply it to staging first: `npm run db:migrate` with staging's connection string.
2. Deploy the code that works with **both** shapes (new column nullable, old tool still fine).
3. Deploy code that uses the new shape.
4. Remove the old column in a later release, never in the same one.

Step 18's rule: a release must be able to go back one version without a
database change. If it cannot, say so in the changelog and plan the roll-forward
instead.

## 5. What to watch in the first ten minutes

| Signal | Where | What is bad |
| --- | --- | --- |
| Error rate on `/mcp` | Metrics | any sustained rise over the previous hour |
| `status: 500` log lines | Logs, filter `level:error` | a new `error` name appearing |
| `status: 401` log lines | Logs | a jump means discovery or token checks broke |
| p95 duration | Metrics | doubling after the release |
| Queue backlog / DLQ | Queues → order-imports-step-18-dlq | messages arriving in the dead-letter queue |
| Workflow failures | Workflows → sales-report-step-18 | failed instances after the release |
| A real tool call | Claude and ChatGPT | one prompt, start to finish |

## 6. Rollback

**Fast path (code only, same version history):**

1. Cloudflare dashboard → Workers & Pages → **learn-mcp-step-18** → Deployments.
2. Find the previous healthy version → **Rollback** (or **Deploy** that version at 100%).

**From the command line:**

```bash
npx wrangler deployments list          # find the previous version id
npx wrangler rollback                   # back to the previous deployment
npx wrangler versions deploy <id>@100%  # or pick a specific version
```

**Practice it now, once, on staging** (this is the step's "do a practice rollback"):

1. Deploy staging as it is. Note the version id: `curl -s .../version`.
2. Change something visible but harmless, for example add `"releaseNote": "practice"` to the `/version` response in `src/index.ts`.
3. `npm run deploy:staging`, then `curl .../version` and see the new id.
4. `npx wrangler rollback --env staging` (or roll back the version in the dashboard).
5. `curl .../version` again: the old id is back, without a code change.
6. Write down in `NOTES.md` how long steps 3 to 5 took.

**What rollback does not fix:**

- A database migration that already ran. Roll back by rolling **forward**: write a new additive migration.
- A deleted or renamed secret, queue or binding. Restore the resource, then re-deploy.
- A client-side cache. A connector that cached the old metadata may need to be removed and added again.

## 7. After the release

- [ ] `CHANGELOG.md` line matches what is live
- [ ] `NOTES.md` has the live `/mcp` URL and the version id
- [ ] `npx wrangler deployments list` shows production on the version you intended
- [ ] Screenshots for the submission are taken against **production** and committed
- [ ] If anything was set aside: the follow-up is written down (issue or note), not remembered
