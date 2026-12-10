https://learn-mcp-step-04.faqehanoor022.workers.dev/mcp

# Step 04 — Auth: Better Auth, companies and roles

**Live `/mcp` URL:** `https://learn-mcp-step-04.faqehanoor022.workers.dev/mcp`
**Defence video:** https://youtu.be/YtzIf-X3omU
**Worker:** `learn-mcp-step-04` (Cloudflare Workers)
**Server:** `stockroom-inventory-step-04` v`0.0.0`
**Transport:** MCP Streamable HTTP at `/mcp`, protocol `2026-07-28`. `createMcpHandler` is created once at module scope; each request builds its own `McpServer` from the verified caller.
**Data:** auth data in Cloudflare D1 (`AUTH_DB`); notes in Workers KV (`NOTES`) under tenant-scoped keys.

## What this step adds

Step 04 puts the notes server behind sign-in and makes it multi-tenant:

- **Better Auth** handles OAuth 2.1 for MCP, using the organization plugin for companies and roles.
- The **company comes from the verified token**, chosen when the user connects. No tool accepts a company or user ID as input.
- **Membership and role are re-checked against D1 on every request**, so removal or demotion takes effect on the next call.
- Notes are stored per company and user, and the existing note resources and prompts keep working.

## How signing in works

1. The client receives `401` from `/mcp` with a `resource_metadata` pointer.
2. It reads `/.well-known/oauth-protected-resource`, then the authorization-server metadata at `/api/auth`.
3. The user signs in on the Worker's pages, chooses a company, and consents.
4. The token is issued for `/mcp`. On each request, the server verifies it, resolves the caller, and confirms the caller is still a member of that company with the expected role.
5. Only then is the tool run, inside that company + user scope.

CIMD (Client ID Metadata Documents) is supported instead of dynamic client registration. The allowlist accepts `https://claude.ai`, `https://chatgpt.com`, and `https://claude.com` style `https://` client metadata URLs on the default port, and rejects userinfo, fragments, custom ports, and non-`https` schemes.

## What is inside

- `src/index.ts` — request routing for `/mcp`, `/api/auth/*`, `/.well-known/*`, and the sign-in, company, consent, and error pages; the MCP handler; tool registration.
- `src/auth/` — Better Auth setup, caller resolution, CIMD allowlist, and the HTML pages.
- `src/tenant/tenant.ts` — `TenantContext`, membership lookup, admin-role check, and the `org:<orgId>:user:<userId>:` key helpers.
- `src/tools/list-company-members.ts` — admin-only tool that re-checks the admin role against D1 immediately before reading members.
- The Step 02 notes tools and the Step 03 `note://` resources and `summarize_notes` prompt are preserved, now scoped by the verified caller.

## Verification

**Local checks**

- `npm test` (Cloudflare Workers pool) → **24/24 passed**, 5 files.
- `npm run test:node` → **41/41 passed**, 3 files.
- `npm run typecheck` (`wrangler types && tsc`) → **passed**.
- `npm run build` → passed in the recorded evidence.

**Live checks** against `https://learn-mcp-step-04.faqehanoor022.workers.dev`

- `GET /mcp` → **401** with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`.
- `/.well-known/oauth-protected-resource` → **200**, resource `/mcp`, authorization server `/api/auth`.
- `/.well-known/oauth-authorization-server/api/auth` → **200** with `authorization_endpoint`, `token_endpoint`, `jwks_uri`, and `client_id_metadata_document_supported: true`.
- `/api/auth/jwks` → **200**.
- `/sign-in`, `/select-company`, `/consent` → **200** HTML.

**Clients and screenshots**

- Works in **Claude**: sign-in, tool discovery, `create_note`, and reading the note back were verified.
- Works in **ChatGPT** as a custom MCP server: OAuth discovery, sign-in, and the notes tools (`create_note`, `list_notes`) were verified.
- `claude.png` and `chatgpt.png` are committed in this step's folder and verified; they show signing in and using your own notes.
- Extra screenshots `claude1.png` (Step 04 tool list), `claude2.png` (create note), and `claude3.png` (note ID exists after creation) are committed too, with private content cropped.

**Secrets:** `BETTER_AUTH_SECRET` is stored with `wrangler secret put`; the repository contains `.dev.vars.example` placeholders only, with no secret values, tokens, or private keys.

## Submission checklist

- [x] Fork synced with the bootcamp repo
- [x] All Step 04 code is in `step-04-auth/` and pushed to my fork
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] Deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Works in claude.ai / Claude Desktop
- [x] Works in ChatGPT as a custom MCP server
- [ ] Project defence recorded (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change I made) and its link added here — **still to record**
- [x] `claude.png` and `chatgpt.png` are committed, verified, and show signing in and using my own notes
- [x] `NOTES.md` starts with this step's live `/mcp` URL
- [x] Reflection at the end of `NOTES.md`, in my own words: what I learned, what was hard and how I got past it, and what I will learn next on my own
- [x] Tagged `step-04-done-v3` and pushed
- [ ] Submitted through the submission form once, after the final step (my action, outside this repo)

## Reflection

**Learned:** Sign-in is only the door: the useful part is that the company and role come from the verified token, membership is re-checked on every request, and note keys carry `org:<orgId>:user:<userId>:` so one company's notes can never be listed or read by another.
**Hard:** The Worker first crashed with `ZodLazy is not a constructor` because the installed copy of Zod was being loaded twice; I got past it by aliasing `zod/v4` to one copy and adding the Cloudflare Vite plugin, then separating the Node tests from the Workers-pool tests so each runtime could be checked properly.
**Next on my own:** Before Step 05 I will record the project-defence video, then read the Better Auth organization plugin docs and the MCP authorization spec, and move the business data to Neon.
