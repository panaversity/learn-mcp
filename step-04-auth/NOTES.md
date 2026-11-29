# Step 04: Authorization with Better Auth and D1

Live `/mcp` URL: `https://learn-mcp-step-04.taha12ok-mcp.workers.dev/mcp`

Date: 28 November 2026

## What this step adds

- Better Auth 1.7.28 as the OAuth server and resource server, using the MCP plugin (`@better-auth/mcp`), with users, sessions, clients and companies in Cloudflare D1.
- `/mcp` now requires an access token. Without one it answers `401` with an RFC 9728 `WWW-Authenticate` challenge pointing at the protected-resource metadata.
- Every user belongs to a company through the organization plugin, and the first sign-in creates one (the user becomes its **owner**, which counts as an admin).
- Notes are per user: every KV key is `org:<orgId>:user:<userId>:note:<noteId>`.
- A new `list_company_members` tool shows the role check: members and owners are treated differently, and a member gets a clear `Forbidden` message.

## Files worth reading

- `src/auth-options.ts` — every Better Auth setting in one place (also used to generate the D1 schema).
- `src/auth.ts` — the instance, built from the Worker's D1 binding, origin and secret.
- `src/identity.ts` — turns token claims into user + company + role, re-checked against D1 on every request.
- `src/notes.ts` — the per-user KV store.
- `src/pages.ts` — the sign-in, company and consent pages the OAuth flow redirects through.
- `src/index.ts` — the router: `/mcp` (protected), `/api/auth/*` and `/.well-known/*` (Better Auth), the three pages.
- `migrations/0001_auth.sql` — the D1 schema, generated with `npm run db:generate-schema`.

## Decisions and client behaviour (28 Nov 2026)

- **Client registration:** Better Auth prefers Client ID Metadata Documents (CIMD) in the 2026-07-28 spec. CIMD needs a fetch transport that resolves DNS once and pins the address, which a Cloudflare Worker cannot provide, so this step uses dynamic client registration (still allowed by the spec) with `allowDynamicClientRegistration` and `allowUnauthenticatedClientRegistration`. Claude and ChatGPT both register themselves when you add the connector.
- **No `/token` route from the JWT plugin** (`disabledPaths: ["/token"]`): a session JWT and an access token share a signing key, so the route is removed rather than trusted.
- **Bundling:** `wrangler.jsonc` aliases `zod/v4` to `zod`. Zod 4 ships both entry points and Wrangler's bundler inlines the library twice otherwise, which breaks its lazy class initialisation at startup (`ZodLazy is not a constructor`).
- **Notes from earlier steps** were stored as `note:<id>`. With per-user keys they are not visible here, which is the point: what one user saved in step 2/3 is no longer shared.

## How I tested it

- `npm run typecheck` — clean.
- `npm test` — 13 tests: the 401 challenge and discovery documents, the D1 schema (all 15 tables), per-user KV isolation, and the role check (member refused, admin and owner allowed).
- Full flow by hand against `wrangler dev` with local D1: dynamic client registration → `/oauth2/authorize` → sign-in → company page (company created) → consent → token exchange → `tools/list` (5 tools) → `create_note`/`list_notes` under the new user's company → `list_company_members` returning the owner.
- Deployed: `wrangler d1 create` → `npm run db:migrate` → `wrangler secret put BETTER_AUTH_SECRET` → `npm run deploy`, then connected from Claude and ChatGPT (see `claude.png` and `chatgpt.png`).
- Screen Recording For Defence video : https://drive.google.com/file/d/1TopVlFL3kC4UeMvLjjMCiNtMwtO5ifsd/view?usp=sharing
