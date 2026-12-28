**Live MCP URL:** https://learn-mcp-step-10.faqehanoor022.workers.dev/mcp
**Defence video:** https://youtu.be/YtzIf-X3omU

# Step 10 Notes - Skills over MCP (shared + per-company skills)

## Status (verified 2026-12-09)

Deployed on 2026-12-07. Read-only checks against the live Worker:

| Request | Result |
| --- | --- |
| `GET /mcp` (no token) | **401** JSON, auth boundary enforced |
| `/.well-known/oauth-protected-resource` and `/mcp` | **200** |
| `/api/auth/.well-known/oauth-authorization-server` | **200** |
| `/sign-in`, `/sign-up`, `/select-company`, `/consent` | **200** `text/html` |

Authenticated skill/tool calls from Claude and ChatGPT are **not yet verified**, and no screenshots exist yet.
The Skills over MCP extension is still rolling out to clients (see the
[client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)); the server registers it with
`strict: false`, so a client without support simply doesn't list skills while the rest of the server keeps
working. The project-defence video (a Step 10 milestone) is not recorded.

## Client support (tested 2026-12-09)

Neither client exposes the Skills extension methods yet:

- **ChatGPT** (custom connector): the server's normal tools are exposed (`list_orders`,
  `get_sales_summary`, ...) but `skills/list`, `skills/get` and `resources/read` are not.
- **Claude**: same - 15 tools exposed (sales, policy search, company tools, widgets' tools), no skills or
  resources methods.

That is the expected `strict:false` fallback - the rest of the server keeps working in both clients, and the
`org_id` injection is still rejected by the tool schema. The skills behaviour itself is covered by the Node
suite (`test/skills.node.test.ts`).

## Deployment record

- **Worker:** `learn-mcp-step-10` -> `https://learn-mcp-step-10.faqehanoor022.workers.dev`
- **D1 (auth only):** `learn-mcp-step-10-auth` (`f16b5bf1-f72a-4def-807e-3bf9b4265a67`)
- **Hyperdrive:** `33135cc6bbd1410c94dedbc98c5ea38b`, query caching **off**, connector role
  `stockroom_connector` (`bypassrls=false`)
- **KV:** `SETTINGS_KV` (`2de8939ef78f43a6b4912d686d5f1127`)
- **Neon:** project `damp-mode-01933772` ("Step 10"), branch `step-10` (`ep-gentle-pine-bdb10kuc`), database
  `neondb`; migrations `0001`-`0009` applied, pgvector `0.8.7`
- **Secrets:** `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (values never committed)
- **Deploy note:** `wrangler.jsonc` carries `"alias": { "zod/v4": "zod" }`; without it the deploy fails
  pre-upload with `ZodLazy is not a constructor` (code 10021), the same issue as steps 4, 7 and 8.

## What this step adds

Skills over MCP (`SkillsExtension`, `SkillSource`, `@modelcontextprotocol/server/ext/skills`,
`SKILLS_LIST_METHOD` / `SKILLS_GET_METHOD`):

- **Shared `monthly-sales-review` skill** (`skills/monthly-sales-review/SKILL.md`): procedure only, no company
  data, and it uses only company-scoped tools.
- **Per-company `company-playbook` skill** rendered from the `company_playbook` table (migration `0009`),
  read inside `forTenant` with `org_id` from the verified token, returned with `cacheScope: private`.
- One extension per server, registered before connecting; per-company results are never cached as public.
  This SDK version applies one cache scope to all skills, so even the shared skill is privately cached.
- `resources/read` returns a `SkillReadResult` (`{ text, mimeType }`), not an MCP `{ contents }` envelope.

## Fix after the audit (2026-12-09)

The browser OAuth pages were missing: `/sign-in`, `/sign-up`, `/select-company` and `/consent` returned **404**
on the deployed server (they were forwarded to Better Auth's API handler, which serves no HTML), so nobody
could sign in from Claude or ChatGPT. The Step 09 page modules (`src/auth/oauth-pages.ts`,
`src/auth/sign-in-page.ts`) were ported in, `src/index.ts` serves the four routes as HTML before the auth
handler, and the consent page looks up the client name from D1 (`oauthClient`, never from the request).
`test/oauth-pages.node.test.ts` adds 16 rendering tests (escaping, signed-query pass-through, CSP nonce,
no inline handlers, no web storage).

Verified after redeploying (`cb9513b4-a7ae-4b77-bf60-2cba387184d9`): all four pages return **200**
`text/html`, the sign-up page posts to the literal `/api/auth/sign-up/email` (the previous script threw
`AUTH_BASE is not defined` in the browser), and `/mcp` still answers **401** without a token.

## What was verified locally

- `npm run typecheck` (`wrangler types && tsc`, strict): **passed**.
- `npm run build` (widgets + Worker via the Cloudflare Vite plugin): **passed**.
- `test/oauth-pages.node.test.ts`: **16 tests passed**.
- Postgres-backed suites need a reachable admin Postgres with pgvector; they were not rerun in this pass.

## Known limitations

- Skills extension client support is partial; the fallback is what keeps the server usable in clients without it.
- No live authenticated skill call, screenshots or defence video yet.
- `npm run test:workers` (Workers pool) does not start in this Windows environment; the Node pool is the evidence.
- The enterprise-tier cloud database and per-company SSO were not part of this step's scope.

## Reflection

- **What I learned:** Skills over MCP `SkillSource`, shared vs per-company skills, `cacheScope private`, the `SkillReadResult` `{text}` shape, `cacheHint`, and the `strict:false` fallback.
- **What was hard / how I got past it:** the `SkillReadResult` vs `{contents}` type error, the generated skill types, a missing lockfile with pinned `@cloudflare/vite-plugin`/`workerd`, and the widget single-file build; I fixed each one and re-ran typecheck/build.
- **What I'll learn next on my own:** live skills in claude.ai/ChatGPT, skill caching, storage-backed shared skills, then the Step 10 defence video.
