# Step 04 Notes - Auth (Better Auth + D1, organizations, roles)

## Live Server URL

**Not deployed.** No live `/mcp` URL yet (no Cloudflare deploy; not verified). Fill in after `wrangler deploy` + secrets.
Local `wrangler dev` previously hit `TypeError: ZodLazy is not a constructor` (workerd `ERR_RUNTIME_FAILURE`); see fix note below. No fabricated deployment.

## What I built
Better Auth OAuth 2.1 + D1 (`learn-mcp-step-04-auth`), organization plugin (companies = tenants, `member`/`admin`, `owner`->admin),
personal company on first sign-in, per-request membership + role re-check against D1, MCP OAuth protected resource at `/mcp`,
CIMD (`@better-auth/cimd`) + Dynamic Client Registration fallback + `jwt`, tenant-scoped KV notes `org:<orgId>:user:<userId>:note:<noteId>`
(per-user, no cross-company reads), admin-only `list_company_members`, preserved note resources/prompts. Zod 4 on every tool input/output.
No secrets committed (`.dev.vars.example` only; real `BETTER_AUTH_SECRET` via `wrangler secret put` + git-ignored `.dev.vars`).

## What I verified locally (no fabrication)
- `npm run typecheck` (`wrangler types && tsc`) -> pass.
- `npm run build` (`vite build` + `@cloudflare/vite-plugin`) -> pass.
- `npm test` (`vitest run`, Cloudflare worker pool) -> see blocker; **not claiming green**.
- `npm run test:node` (`vitest.node.config.ts`) -> 23/23 node tests pass.
- Local D1 migrations `migrations/0001_better_auth.sql`, `migrations/0002_rate_limit.sql` apply locally (`npm run db:migrate:local`).
- `*.node.test.ts` + saved `evidence/` excluded from the Cloudflare pool (`vitest.config.ts`); `test:node` runs node-pool tests.

## ZodLazy / two-copies-of-Zod fix
`wrangler dev --local` / `wrangler deploy` can fail `TypeError: ZodLazy is not a constructor` when the bundle has two copies of Zod
(`zod` + `zod/v4`; `@modelcontextprotocol/core@2.4.0` recursive `JSONValueSchema + z.lazy`; `@cloudflare/vitest-plugin` nested `zod@4.6.6`).
Applied README-documented fix in `wrangler.jsonc`: `"alias": { "zod/v4": "zod" }`. `@cloudflare/vite-plugin` `npm run build` used for deploy.
**Runtime `wrangler dev`/`wrangler deploy` NOT verified in this sandbox** (workerd can't start here; Cloudflare creds + D1/KV not configured).

## Resource IDs / placeholders (fill before deploy; not secrets but your own account IDs)
`wrangler.jsonc`: `REPLACE_WITH_STEP_04_KV_ID`, `REPLACE_WITH_STEP_04_D1_ID`. Fill `AUTH_DB.database_id`, `NOTES` KV id; `BETTER_AUTH_URL`,
`BETTER_AUTH_SECRET`. `compatibility_date 2026-11-29`. Apply D1 migrations remote. No remote resource configured.

## Known blockers (not done; honest)
- `npm test` Cloudflare worker pool previously `[vitest-pool] Failed to start cloudflare-pool worker` / `write EOF`, saved
  `evidence/tests-vite.log` 6 failed (incl. Windows `bufferutil` require from `@cloudflare/vitest-plugin`); not claiming it passes.
  Node-pool tests (`test:node`, 23) are green. `wrangler dev --local`/`wrangler deploy` not verified; ZodLazy fix applied, runtime unverified.
- No live `/mcp`, no `wrangler deploy`, no `claude.png` + `chatgpt.png`, no project-defence video link (milestone step 4; not fabricated),
  no `step-04-done` tag, no commit/push (your call).
- Full D1/KV + live OAuth/MCP in claude.ai/ChatGPT pending.

## What I would do differently next time
(see Reflection)

## Reflection
- **What I learned:** OAuth-protected MCP + tenant-from-token; membership/role re-checked per request; tenant-scoped KV keys; Better Auth org plugin; two-copies-of-Zod startup break.
- **What was hard / how I got past it:** workerd `ZodLazy is not a constructor`; applied `alias zod/v4->zod` + `@cloudflare/vite-plugin`; separated node-pool vs Cloudflare-pool tests; Windows `bufferutil`.
- **What I'll learn next on my own:** reproducing `wrangler dev`/`deploy` startup in a clean env; verifying claude.ai/ChatGPT OAuth + CIMD live; then step 5+ on Neon.

(Nothing here claims deployment, screenshots, defence, tests-not-run, or tag. Replace placeholders; verify live `/mcp`; then tag `step-04-done`.)
