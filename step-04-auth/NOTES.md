Live MCP URL: https://learn-mcp-step-04.aqma.workers.dev/mcp

# Step 04 notes: authorization with Better Auth and D1

The notes server from steps 2 and 3, now behind OAuth sign-in. Claude and ChatGPT sign a user in when they add the connector, every request carries a token, and every user belongs to a company (a tenant) with a role. Each user sees only their own notes.

Screenshots: `claude.png` and `claude-01.png` (Claude), `chatgpt.png` and `chatgpt-1.png` (ChatGPT).

## How signing in works

1. The app calls `/mcp` with no token and gets `401` with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
2. It reads that document, which names the authorization server (`<origin>/api/auth`), then reads its metadata (`/.well-known/oauth-authorization-server`). The metadata advertises both registration methods: Client ID Metadata Documents (CIMD, the one the 2026-07-28 spec prefers) and Dynamic Client Registration (DCR, the fallback).
3. The app registers. With CIMD its `client_id` is an HTTPS URL to a JSON file describing it, which our server downloads. With DCR it posts its details to `/api/auth/oauth2/register`.
4. The browser opens our pages: **sign in** (or create an account), **choose a company**, then **allow**. The consent page shows the host the approval will be sent back to, because an app registered with DCR can call itself anything.
5. The app exchanges the code (with PKCE) for an access token. It is a JWT, valid for 1 hour, whose audience is exactly our `/mcp` URL and which carries the chosen company as `org_id`. A refresh token lasts 30 days.

## Decisions

| Choice | What I picked | Why |
| --- | --- | --- |
| Sign-in method | Email and password (at least 10 characters) | Nothing extra to set up. Passwords are hashed before they are stored. |
| Which company a connection is for | A company picker between sign-in and consent | A user can belong to several companies. The choice is saved with the consent and put in the token. |
| Client registration | CIMD, with DCR as the fallback | CIMD is what the spec prefers; DCR keeps older clients working. The Worker logs which one each app uses. |
| Role | Looked up in D1 on every request, never put in the token | A demotion or removal takes effect on the next call, not when the token expires. |
| Notes storage | A new KV namespace for step 4 | The notes graded in steps 2 and 3 stay untouched. |
| Pages | Plain HTML served by the Worker | Small and readable; React arrives in step 9. |
| Rate limiting | Counters in D1 | A Worker's memory isn't shared between copies, so in-memory counters wouldn't hold. |

## Tenant isolation

- **Where the company comes from:** only from the verified token (`org_id`), chosen when the user connected. No tool takes a user or company ID as input.
- **Membership is re-checked on every request** (`src/auth/caller.ts`). If the user was removed from the company, `/mcp` answers `403` even though the token is still valid.
- **Notes keys** are `org:<orgId>:user:<userId>:note:<noteId>`, built in one place (`prefixFor` in `src/notes/store.ts`) from the verified caller. Listing only scans the caller's prefix, so another user's note can't be read, listed or deleted, even by a colleague in the same company. The store refuses an ID with anything but letters, digits, `_` and `-`, so an ID can never reach into another prefix.
- **`list_company_members` is admin-only** and only ever shows the caller's own company. A member gets a `Forbidden (403)` tool error.

## Layout

- `src/auth/auth.ts`: the Better Auth configuration (D1, `jwt`, `mcp`, `cimd`, `organization`), built on the first request because Workers forbid I/O at load time.
- `src/auth/caller.ts`: the per-request `Caller` (user, company, role) and the membership lookup.
- `src/auth/client-metadata-fetch.ts`: how the server downloads a CIMD document (HTTPS and public hostnames only, no redirects, 5-second timeout, 64 KB limit, and a log line with the real reason when it fails).
- `src/auth/pages.ts`: the sign-in, company picker and consent pages.
- `src/index.ts`: routes the auth endpoints and discovery documents, and guards `/mcp` with `requireMcpAuth`.
- `src/tools/get-current-user.ts` and `src/tools/list-company-members.ts`: the two new tools.
- `migrations/0001_better_auth.sql`: the auth tables, generated from `better-auth.schema.ts` with `npm run auth:generate`.

## Tests

24 tests, all passing. They sign in for real, through the same OAuth flow Claude uses (`test/helpers/sign-in.ts`), against a D1 test database with the migration applied.

- `test/auth.test.ts`: discovery metadata, the `401` and its header, a foreign token, the caller reaching a tool, a demotion applying on the next call, a removed member getting `403`.
- `test/isolation.test.ts`: a colleague in the same company and a user in another company can't read, list, see as a resource or delete a note, and a member can't call `list_company_members`. I checked that this test catches a leak: with the user left out of the key it fails.

## Security review (prompt 8)

Fixed: only a verified email may accept a company invitation; the consent page shows where the approval is sent; per-version preview URLs are off; the CIMD host check also catches names with a trailing dot.

Still open: the "notes changed" notification goes to every client listening on the same copy of the Worker, whatever their company. It carries no data, only a signal to re-list, but it is a small cross-tenant signal.

## Problems I hit

- **ChatGPT:** the first connection failed with `invalid_client` / "Failed to fetch metadata document (network error or redirect blocked)", which means ChatGPT was using CIMD and our download of its document failed. It worked on a later try without any change to the server, so it was probably a temporary network problem. The extra logging now records the real reason if it happens again.
- **Local testing:** an old `wrangler dev` from step 1 was still holding port 8787, so requests reached the wrong server. Close old dev servers before testing.
- **Tests:** the Worker is bigger with Better Auth, so the first request in each test file takes about 3 seconds. The test timeout is 15 seconds.
