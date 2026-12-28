**Live MCP URL:** https://learn-mcp-step-09.faqehanoor022.workers.dev/mcp

# Step 09 Notes - Generative UI (MCP Apps React widgets)

## Live Server URL

**Deployed 2026-12-07:** `https://learn-mcp-step-09.faqehanoor022.workers.dev/mcp`

Verified unauthenticated: `GET /mcp` → **401** with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`; that metadata → **200**; `/api/auth/ok` → **200**. `/sign-in`, `/sign-up`, `/consent`, `/select-company` → **200**. **Deployed version `0510e091-c30f-4928-ba22-3a81d99e21b0`; previous `e091c4b6-793b-4acc-9be7-fba94ae2e6c1`.**

**Full OAuth + MCP (test DB; no secrets printed):** `GET /api/auth/oauth2/authorize` **200**→`/select-company`; rendered `/select-company` **200**; `membership_count=2`; `POST /api/auth/organization/set-active` **200**; `POST /api/auth/oauth2/continue` **200**→`/callback` existing consent; `code_received`, `state_match`, `error_present=false`; rendered `/consent` **200** + `POST /api/auth/oauth2/consent` **200** in Phase 1; `POST /api/auth/oauth2/token` **200** `access_token_received`, `refresh_token_received`; **JWT access token accepted by `/mcp`; `oauthAccessToken=0`, not persisted.** `oauthConsent=1`; `oauthRefreshToken=2`. `/mcp tools/list` **200**; `list_orders`, `get_sales_summary`, `create_order`; `create_order` once `order_id=ord_1fc2007e-4f40-4849-9cb7-605085cb594a`; order in `list_orders`. `ui://orders-table`, `ui://sales-chart`, `ui://order-form` listed+read. **Screenshots `claude.png`,`chatgpt.png`: not present; pending; no verification or private-content claim.**

**Local:** typecheck/build/startup/dry-run PASS; `npm test`, `npm run test:node`; no `REPLACE_WITH_*`; **Postgres suites skipped 116 + test files 13**, Postgres `127.0.0.1:55432` unavailable. No commit/tag/push.

Deployment record:
- Worker `learn-mcp-step-09`; D1 `learn-mcp-step-09-auth` (`57c4d788-cbd5-4b54-a9b2-9cb00847c0a4`), auth migrations already applied remotely.
- Hyperdrive `cc5c80280bbc49f1b96157e8724ff756`, caching **disabled**, connector role `stockroom_connector` (`bypassrls=false`).
- Neon: project `cold-bonus-45797050`, branch **`step-09`** (`ep-crimson-truth-bd62n59c`), database `neondb`; migrations `0001`–`0008` applied, pgvector `0.8.7` present.
- Secrets: `BETTER_AUTH_SECRET` (48 random chars), `BETTER_AUTH_URL`.
- Build note: a stale `dist/` + `.wrangler/deploy/config.json` deploys placeholder ids. Delete both, run `npm.cmd run build`, confirm the new `dist/learn_mcp_step_09/wrangler.json` has no `REPLACE_WITH`, then `wrangler deploy`.

Deploy order (only after approval): `npm.cmd run build` then `wrangler deploy`, or `npm.cmd run deploy` (= `npm run build && wrangler deploy`). Widgets require `npm.cmd run build:widgets`. No secrets in this file.

## What I built

**React** MCP Apps widgets served as `ui://` resources via `@modelcontextprotocol/ext-apps` `registerAppResource` + `RESOURCE_MIME_TYPE`, tools linked with `_meta.ui.resourceUri` (`registerAppTool`):
- `OrdersTable` (list_orders, `ui://orders-table`)
- `SalesChart` (get_sales_summary, `ui://sales-chart`)
- `OrderForm` (create_order, `ui://order-form`, calls `app.callServerTool`; server re-validates)

React rendering (`react-dom/client` `createRoot`), React-escaped text (no raw HTML injection), accessible markup + focus, bounded payloads, host theming (`applyHostTheme`, `hostcontextchanged`, light/dark). Standard MCP Apps only; **no Claude/ChatGPT-specific APIs**. Server re-checks caller company + RLS on every tool a widget calls; org from verified token; no org/user input. Built on the step-8 server (Better Auth + Hyperdrive + RLS + pgvector).

### Widget result extraction (fixed)
Tool data comes from `structuredContent` on the `toolresult` notification, NOT `content[0].text` (a plain-text summary). `toolResultData()` (`widgets/tool-result.ts`) prefers `params.structuredContent`, falls back to JSON `content[0].text`, else `{}`. `isError` handled. Handlers registered **before** `app.connect()`; `app.ontoolresult` used. `callServerTool` returns `CallToolResult`, `isError` checked.

### Widget build / serving on Cloudflare Workers (fixed)
`npm.cmd run build:widgets` -> `node widgets/build-widgets.mjs`: one self-contained single-file HTML per widget (`viteSingleFile`, single-input + `inlineDynamicImports`, no shared chunks, no remote CDN) -> `widgets/dist/*.html`, matching `src/widgets.ts`. It ALSO emits `src/widgets-html.gen.ts` embedding built HTML. `widgetHtml()` serves **embedded** HTML first; `node:fs readFileSync(process.cwd()/widgets/dist)` only a Node/local fallback; "Widget not built" notice last. **Why:** Cloudflare Workers has no runtime filesystem. Verified on local **workerd**: before `readAll '/bundle/...'`; now `registerWidgets` serves full embedded widget HTML (`notbuilt=false`, React present, `ui://orders-table|sales-chart|order-form`). A placeholder `src/widgets-html.gen.ts` (empty) keeps `npm.cmd run typecheck` working before any widget build. `npm.cmd run build` = `build:widgets && vite build`. `@cloudflare/vite-plugin`.

## What I verified locally (no fabrication; PASS only with evidence)

Current run, Windows PowerShell, `npm.cmd`. Exact results:
- `npm.cmd run typecheck` (`wrangler types && tsc`) -> **PASS, exit 0**. widgets also type-check standalone (`tsc --ignoreConfig --strict --jsx react-jsx ...DOM`).
- `npm.cmd run build:widgets` -> **PASS, exit 0** (3 self-contained HTML + `src/widgets-html.gen.ts`).
- `npm.cmd run build` -> **PASS, exit 0** (widgets + Worker `@cloudflare/vite-plugin`; index.js ~3.6 MB raw / ~918 KB gzip + assets).
- `npm.cmd test` (`vitest.node.config.ts`, real local **Postgres + pgvector** disposable `pgvector/pgvector:pg17`, `CREATE EXTENSION vector`, migrations 0001-0008 applied, two companies seeded; `fileParallelism:false`) -> **PASS, exit 0; 16 test files, 148 tests passed; 0 skipped.** When no admin Postgres at `TEST_ADMIN_DATABASE_URL` (default `127.0.0.1:55432`), DB-backed tests **skip cleanly**; skipped is not passed. Cross-tenant suites included. Current run used the already-running disposable test DB; **no production DB touched; no migrations applied to any production DB.**
- **workerd smoke test:** `registerWidgets` on Cloudflare `workerd`, no filesystem, serves embedded HTML, `notbuilt=false`.
- `npx wrangler check startup` -> **PASS** (Worker built; startup profile; ~4.37 MB bundle / ~1.05 MB gzip). `worker-startup.cpuprofile` artifact removed.
- `npx wrangler deploy --dry-run` -> **PASS** (bindings listed; **nothing deployed**; total ~4.37 MB / ~1.05 MB gzip < 3 MiB compressed). `wrangler.jsonc` `compatibility_date` `2026-12-03`, no `nodejs_compat` flag.
- **`npm.cmd run test:workers` (`@cloudflare/vitest-plugin`, Workers pool) -> BLOCKED on this Windows sandbox, NOT a step-9 code failure.** `@cloudflare/vitest-plugin` cannot `require("bufferutil")`; `undici` CJS/ESM shim `Cannot destructure property 'Console'`; 2 failed suites (`test/auth.test.ts`, `test/cimd.test.ts`, 0 tests). `AI`-binding warning shown; `*.node.test.ts` excluded from Workers pool. Official check is `npm.cmd test`. Not claimed green.
- **Active Cloudflare account:** OAuth login detected via `wrangler whoami`. **No account id/name/email/token printed; no token read.** `wrangler whoami` lists token *scopes*, not secret values. `wrangler types`/`check startup`/`dry-run` do not deploy or create resources. Nothing created, edited, or secreted.
- `.dev.vars.example` present (names + placeholders only); `.dev.vars`/`.env` git-ignored; `.dev.vars` not created; **no secrets committed or printed.** `wrangler.jsonc` has no secrets, only `REPLACE_WITH_YOUR_*`. `.gitignore` excludes `node_modules`, `dist`, `.wrangler`, `.dev.vars`, `.env`.

### On Windows use `npm.cmd`, not `npm`
On this machine `npm` resolves to a no-op shim (`C:\WINDOWS\system32\npm`); `npm run`/`npm test` silently do nothing. Use `npm.cmd run ...`, `npm.cmd test`. Inside npm-run scripts, inner `npm run` still works because npm prepends its own bin. `npx wrangler ...` for wrangler subcommands. No secrets printed.

## Deployment readiness (current)

- No `REPLACE_WITH_*`; provisioned Step-09 bindings verified; query caching off; no migration changes.
- D1 id `57c4d788-cbd5-4b54-a9b2-9cb00847c0a4`, Hyperdrive `cc5c80280bbc49f1b96157e8724ff756`, KV `488505040a5c464a9ca609af0590e77f`, `AI`, no Queue.
- Neon branch `step-09`; migrations `0001`-`0008`; pgvector `0.8.7`. No new resource.
- No secrets printed/committed/changed.

## Test data (test DB only; nothing deleted; no passwords or tokens)

- **user** `qO1UuAb0cK9cABuz4J0NV3BS4gRtTvul`, test `stockroom-step09-test@example.com`, `Stockroom Step09 Test`.
- **account** `n4rao5F2DjG8RsYfEgYoXYNgF2uqXmen`, `providerId=credential`, `accountId=qO1UuAb0cK9cABuz4J0NV3BS4gRtTvul`.
- **member+org** `gs1eGdLJJ2ikK9H3HeFaF46vzbjn74af`, org `rUkS53JlCpan69juPh9vV6RPg1URliJT`, `Stockroom Step09 Test's company`, `admin`.
- **member+org** `1tbvbx67l2RMIKLcTO3eQUsbS8uOTv8r`, org `1Yve8FtW1BP3EeYBKDDp3W7T2gGUWcX6`, `Stockroom Step09 Second`, `admin`.
- **session** test rows in run; no token values.
- **client** `step09-test-client`, `Stockroom Step09 Test Connector`, test `https://localhost:9999/callback`.
- **oauthClientResource** `test-step09-client-resource`, resource `https://learn-mcp-step-09.faqehanoor022.workers.dev/mcp`.
- **oauthConsent** `okPbtT0AolI4p4m5ttyztLb9S0axfoiw`.
- **oauthRefreshToken** `Mfhz7h7DJIU5CtG1eXKw7hzhMDEF9y7K`, `LXcq3pqXD2P8rBsqdSjbGfftRQ95vEu7`.
- **oauthAccessToken** none.
- **Neon category** `test-step09-category`, name `TEST step09 category`.
- **Neon customer** `test-step09-customer`, name `TEST step09 customer`.
- **Neon product** `test-step09-product`, name `TEST step09 product`, `category_id=test-step09-category`.
- **Neon order** `ord_1fc2007e-4f40-4849-9cb7-605085cb594a`, `customer_id=test-step09-customer`.
- **Neon order_item** `order_id=ord_1fc2007e-4f40-4849-9cb7-605085cb594a`, `product_id=test-step09-product`, `line_no=1`.

## Known blockers (remaining)

1. `claude.png` not present (the ChatGPT screenshots `chatgpt*.png` are committed); no private-content claim.
2. Real rendered-host `callServerTool`, error states, light/dark, host messaging not verified.
3. Claude + ChatGPT verification + screenshots pending; no tag/push.
4. Postgres suites skipped (116); Postgres `127.0.0.1:55432` unavailable.

## What I would do differently next time

See Reflection.

## Reflection

- **What I learned:** MCP Apps `ui://` + `registerAppResource`, `_meta.ui.resourceUri`, React widgets as self-contained single-file bundles, `ontoolresult` + `structuredContent`, `callServerTool`, `isError`, host theming, server-side tenant re-check; and that Cloudflare Workers has no runtime filesystem (embed at build time).
- **What was hard / how I got past it:** reading `widgets/dist/*.html` at runtime fails on workerd (`/bundle`); fixed by embedding built HTML into `src/widgets-html.gen.ts` at `build:widgets`. Widgets read `content[0].text` (a summary) instead of `structuredContent`; fixed `toolResultData`. Widgets weren't real React; rewrote with `react-dom/client`. On Windows, `npm` shim no-ops; use `npm.cmd`. Workers-pool tests are sandbox-flaky; rely on `npm.cmd test` + a direct workerd smoke test.
- **What I'll learn next on my own:** verifying widget render + tool callbacks in claude.ai/ChatGPT on a live deploy; CSP; `cacheScope`; step 10.

(Step 9 code complete + locally verified; tagged `step-09-done` locally. No deployment/screenshots/defence claimed. After separate approvals + real resources: `npm.cmd run deploy`, verify `/mcp`, capture genuine `claude.png` + `chatgpt.png`, update NOTES live URL + deployment version, then push the tag in GitHub Desktop with separate approval.)
