# Step 09 Notes - Generative UI (MCP Apps React widgets)

## Live Server URL

**Not deployed.** No live `/mcp` URL (no Cloudflare deploy; not verified). Fill in after `npm run build && wrangler deploy`.
Widgets require `npm run build:widgets` (self-contained `widgets/dist/*.html`). No fabricated deployment.

## What I built
React MCP Apps widgets served as `ui://` resources via `@modelcontextprotocol/ext-apps` `registerAppResource` + `RESOURCE_MIME_TYPE`,
tools linked with `_meta.ui.resourceUri`: `OrdersTable` (list_orders), `SalesChart` (get_sales_summary), `OrderForm` (create_order).
Standard MCP Apps only; no Claude/ChatGPT-specific APIs; tenant re-checked server-side; every tool a widget calls re-checks caller company + RLS;
no org/user input; small payloads; host theming. Built on the step-8 server (Better Auth + Hyperdrive + RLS + pgvector).

## Widget build (fixed)
`npm run build:widgets` -> `node widgets/build-widgets.mjs`: one **self-contained single-file HTML** per widget (`viteSingleFile`,
single-input + `inlineDynamicImports`, no shared chunks, no remote CDN) -> `widgets/dist/{orders-table,sales-chart,order-form}.html`,
matching `src/widgets.ts` `widgetHtml()` reading `widgets/dist/<file>.html`. (Previously emitted split `dist/assets/*.js`, not `.html`,
so widgets fell back to "Widget not built."; `vite-plugin-singlefile` added.) `npm run build` = `build:widgets && vite build`.
**Caveat (not verified):** `widgetHtml` uses `node:fs readFileSync(process.cwd()/widgets/dist...)`; confirm reading works in the Worker
runtime / `@cloudflare/vite-plugin` packaging on Cloudflare; `process.cwd()` inside Workers; not verified against a live host.

## What I verified locally (no fabrication)
- `npm run typecheck` -> pass. `npm run build:widgets` -> `widgets/dist/*.html`. `npm run build` -> pass.
- `npm test` (`test:node`) -> pure-logic tests pass; **Postgres-backed suites require a reachable admin Postgres** (see blockers); not claiming green.
- `.dev.vars.example` added. No secrets committed.

## Known blockers (not done; honest)
- Postgres-backed tests need reachable admin Postgres `127.0.0.1:55432` (Docker) + provisioned DB (+pgvector); see repo test notes.
  `TEST_DB_READY` contradiction in steps 6+ noted in repo audit; not re-fixed here. Not verified here.
- `wrangler dev`/`wrangler deploy` not verified (workerd/creds in sandbox). ZodLazy fix is in step-4; step-9 deploy order `npm run build && wrangler deploy`.
- No live `/mcp`, no `claude.png` + `chatgpt.png` showing a rendered widget in **Claude** and **ChatGPT**, no `step-09-done`, no commit/push.
- `REPLACE_WITH_YOUR_D1_DATABASE_ID` / `REPLACE_WITH_YOUR_HYPERDRIVE_CONFIG_ID` / `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`; SETTINGS_KV/D1/Hyperdrive ids.
- `wrangler.jsonc` placeholders; `SETTINGS_KV`, `AUTH_DB`, `HYPERDRIVE`, `AI` bindings; query caching OFF. Widget rendering in real hosts not verified.

## What I would do differently next time
(see Reflection)

## Reflection
- **What I learned:** MCP Apps `ui://` + `registerAppResource`, self-contained single-file widgets, `_meta.ui.resourceUri`, server-side tenant re-check, host theming.
- **What was hard / how I got past it:** widget build produced split JS not `widgets/dist/*.html`; built per-widget single-file HTML (`viteSingleFile`, `inlineDynamicImports`, single input); output path matched to `widgetHtml`.
- **What I'll learn next on my own:** verifying widget render + `node:fs` read on Cloudflare Workers + in claude.ai/ChatGPT; MCP Apps `ontoolresult`; CSP; then step 10.

(No deployment/screenshots/defence/tag claimed. Run `npm run build:widgets`, verify in Claude + ChatGPT, then tag `step-09-done`.)
