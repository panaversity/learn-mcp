# Step 10 Notes - Skills over MCP (shared + per-company skills)

## Live Server URL

**Not deployed.** No live `/mcp` URL (no Cloudflare deploy; not verified). Fill in after `npm run build && wrangler deploy`.
Widgets require `npm run build:widgets`. No fabricated deployment. **Milestone (step 10): project-defence video link (not recorded; not fabricated).**

## What I built
Skills over MCP extension (`SkillsExtension`, `SkillSource`, `@modelcontextprotocol/server/ext/skills`, `SKILLS_LIST_METHOD`/`SKILLS_GET_METHOD`):
- shared `monthly-sales-review` skill (`skills/`, no company data; `cacheScope public`);
- per-company `company-playbook` skill rendered from DB `company_playbook` (`org_id`; `forTenant`; `cacheScope private`);
- per-company skills listed + served only to that company; identical not-found for no-caller; `cacheScope private` for per-company results;
- `resources/read` returns a `SkillReadResult` `{ text, mimeType }` (not an MCP `{ contents }` envelope); `skills/list`, `skills/get`, `resources/read`;
- one extension per server, `strict:false`, `cacheHint CACHE_PRIVATE`, registered before connecting; **fallback: rest of server works if client lacks skills**;
- client-support status vs client matrix noted; tenant isolation preserved (step-7/8/9 server, Better Auth + Hyperdrive + RLS; no org/user input;
  membership/role re-checked per request; shared skill no company data; per-company results not public-cached); MCP Apps widgets (step 9) retained.
No secrets; `.dev.vars.example` added; no `NOTES.md` fabrication.

## Skills over MCP support status
Client support rolling out; `strict:false` + fallback; verify in claude.ai/ChatGPT; see client matrix. Record support + fallback in NOTES when testing live.

## Typecheck fix (Step 10 skills.ts)
`SkillReadResult` is `{ text: string; mimeType?: string } | { bytes: Uint8Array; mimeType?: string }`, NOT `{ contents: [...] }`.
Fixed `read()` to return `{ text, mimeType }`; removed `as SkillReadResult`. `npm run typecheck` now passes.
`npm install` + committed `package-lock.json`; `@cloudflare/vite-plugin` pinned `1.70.2`; `workerd@1.20261127.1`; `allowScripts` matches.

## Widgets (step 9 retained)
`npm run build:widgets` -> self-contained `widgets/dist/*.html` (`widgetHtml` reads `widgets/dist/<file>.html`); `npm run build`. `node:fs` read caveat noted.

## What I verified locally (no fabrication)
- `npm run typecheck` (`wrangler types && tsc`) -> pass. `npx tsc` -> pass. `npm run build` + `npm run build:widgets` -> pass. `package-lock.json` present.
- `npm test` (`test:node`) -> pure-logic tests pass; **Postgres-backed suites require reachable admin Postgres + pgvector**; not claiming green here.

## Known blockers (not done; honest)
- `wrangler dev`/`wrangler deploy` not verified (workerd/creds in sandbox); ZodLazy fix step-4; `npm run build && wrangler deploy`.
- No live `/mcp`, no `claude.png` + `chatgpt.png` (monthly-sales-review + company playbook in Claude/ChatGPT or client-support note),
  no project-defence video link (milestone step 10; not recorded), no `step-10-done`, no commit/push.
- `REPLACE_WITH_YOUR_*` placeholders; SETTINGS_KV/D1/Hyperdrive ids; `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`; `DATABASE_URL` (migrations only);
  `BETTER_AUTH_*`; `WORKERS_AI_API_TOKEN`; `EMBEDDER`; `ENTERPRISE_DATABASE_URLS`; query caching OFF; pgvector (step 8+).
- Skills extension client support partial; fallback verified only locally; **`node:fs` read on Workers** not verified; live MCP not verified.
- Postgres tests need admin PG + pgvector; `TEST_DB_READY` contradiction (repo) not re-fixed here.

## What I would do differently next time
(see Reflection)

## Reflection
- **What I learned:** Skills over MCP `SkillSource`, shared vs per-company skills, `cacheScope private`, `SkillReadResult` `{text}` shape, `cacheHint`, `strict:false` fallback.
- **What was hard / how I got past it:** `SkillReadResult` vs `{contents}` (TS2352); generated `SkillReadResult` shape; missing lockfile + pinned `@cloudflare/vite-plugin`/`workerd`; widget single-file build.
- **What I'll learn next on my own:** live skills in claude.ai/ChatGPT; skill `cacheScope`; `memorySkillFiles`/storage-backed shared skills; retrieval/tenant tests against real Neon+pgvector; then milestone defence.

(No deployment/screenshots/defence/tag claimed. Verify typecheck + `skills/list` + `skills/get` + `resources/read` + tenant isolation + live `/mcp`, then tag `step-10-done`.)
